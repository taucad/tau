---
title: 'Formal Verification Policy'
description: 'What must be formally verified and with which tool (Kani, Lean, TLA+ with TLC), and the rules for specs, proofs and conformance: homes, verdicts, the runner, pinned tools, the drift gate and Rust crates.'
status: active
created: '2026-09-25'
updated: '2026-12-29'
related:
  - docs/research/agent-substrate-formal-methods-blueprint.md
  - docs/research/verified-agent-substrate-charter.md
  - docs/policy/testing-policy.md
  - docs/policy/xstate-policy.md
  - docs/policy/tool-output-location-policy.md
---

# Formal Verification Policy

Internal reference for what Tau proves and how: which tool fits which code, and the rules for TLA+ specs, Lean proofs, Kani proofs and the conformance checks that tie them to the code. The runner for TLA+ and Lean is `@taucad/formal` in `tools/formal`.

## What Is Proved

**Everything Tau decides is formally verified.** New or changed logic arrives with its proof in the same pull request. Do not write a unit test in its place.

1. **Separate the decision from the effect.** Write the rule as a pure function, from a state and an event to a new state and what to do. The code around it gathers facts, asks the rule and does what it says.
2. **Name the property before the code**: what must always hold, what must never happen, what must end.
3. **Pick the tool by the code**, from the table below.
4. **For a defect, first state the property it broke** and see the proof fail. Then fix it. The counterexample is the regression check.
5. **Say what was proved**: the property, the bounds and what was assumed. "Verified" without them is no claim.

| Code                                                                                                               | Prove it with                     | What ties the proof to the code                                                        | Example                                 |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------- |
| A rule, parser, byte format or index calculation in Rust, over bounded data                                        | Kani                              | Kani reads the same source that ships                                                  | `libs/git-engine/core/src/proofs.rs`    |
| A rule over histories, sets or numbers of any size; an algorithm's correctness; a theorem about geometry           | Lean                              | The Rust is generated from the model, or the code is compared with the model's goldens | `libs/git-engine/specs/lean`            |
| An order of events between processes, devices, workers or retries, with crashes and lost messages                  | TLA+ with TLC                     | Trace replay and the drift gate (rule 12)                                              | `apps/libs/api-billing/specs`           |
| An XState machine                                                                                                  | TLA+ with TLC                     | Replay of the exported covering suite, [XState policy](xstate-policy.md)               | `packages/camera/specs`                 |
| A pure decision in TypeScript                                                                                      | Lean                              | Differential test against committed goldens (rule 10)                                  | `apps/libs/chat-ui/specs/lean`          |
| A decision in Swift                                                                                                | None there: move it to Rust, Kani | The app calls the proved function                                                      | `apps/rev-zero/core` (trunk `rev-zero`) |
| Numerical work whose result can be checked: a solver, a mesher, a boolean, an optimiser, also in a foreign library | Kani or Lean, on the checker      | Every result passes the proved checker before it is used                               |                                         |

When two fit, prefer the one that reads the code that ships: Kani, then generated code, then a model beside the code.

**Numbers.** Floating-point results are seldom proved equal to the mathematics. Prove what is discrete (topology, indexing, units, termination, what is reused and when). For the rest, have the code return something a small proved checker can judge, such as a residual, an error bound or a closed surface, and refuse a result that fails it. Report the bound with the result.

### What Proofs Do Not Cover

These need a check that runs the real thing. They are not a way around a proof for logic that happens to sit nearby.

- **Conformance**: replay, differential, drift and trace tests, which tie a model to the code.
- **What others wrote**: a browser, a GPU, an operating system, a database, the network, a CAD kernel. Check against the real one, not a mock, end to end or side by side with an independent implementation.
- **What people see**: look at it, in the running application or its photographs.
- **Types and tooling**: type tests, lint-rule cases and the repository's own validators.

Existing tests stay and keep gating. Remove one only in the change whose proof covers what it checked. A coverage threshold is no reason to add a unit test: when logic moves behind a proof, exclude that file from coverage and name the proof beside the exclusion.

## Rationale

A model is only evidence while it runs against the code it describes. These rules make verdicts data, keep every run bounded and reproducible, and fail a change when code and model move apart. A unit test shows that one case works; a proof covers every case within its stated bounds, which is what lets agents change code quickly without a person rereading all of it.

## Rules

### 1. Models Before Code

A change to a cross-process protocol or an owner machine's public alphabet lands in this order: the spec with today's counterexample recorded as a `defect`; the target spec passing; the conformance adapter; then the code.

**Why**: A counterexample found after the code ships is a bug report, not a design check.

### 2. Homes and Names

Specs live in the owner project's `specs/` directory. Modules that `EXTENDS` or `INSTANCE` each other share one directory; an owner with several protocol families uses one subdirectory per family (`specs/turn/`, `specs/checkout/`).

| File                                             | Meaning                                                                    |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `<Module>.tla`                                   | Hand-written module, named after the protocol                              |
| `<Module>Today.tla`, or `today-*` configurations | The as-built model                                                         |
| `MC_<Module>.tla`                                | A checking instance                                                        |
| `<Module>.<scenario>.cfg`                        | One TLC configuration                                                      |
| `<Module>/`                                      | The model's data: fixtures, traces, generated files, mutants, `drift.json` |
| `<Module>/reviews/<yyyy-mm-dd>-<slug>.md`        | One acknowledgement that a change to a reviewed source keeps the model     |
| `expected.json`                                  | One per directory that holds modules                                       |
| `specs/lean/`                                    | Lean files, flat, with `lean-toolchain` and their own `expected.json`      |

Specs are excluded from the `production` input, so a spec edit never rebuilds a dependant.

**Why**: A model next to the code it constrains changes in the same review, and one layout lets the runner find every configuration without a registry of paths.

### 3. Hand-Written Specs

Write specs from rulings and invariants. Extraction from a machine config is for bootstrap or migration evidence only.

**Why**: A spec generated from the code checks the code against itself.

### 4. Every Verdict Is Recorded

Every configuration, Apalache command and log case has an entry in `expected.json` with a tier and an expected verdict. A non-pass verdict names its `kind`:

| Kind      | Meaning                                 | Lifecycle                                             |
| --------- | --------------------------------------- | ----------------------------------------------------- |
| `defect`  | Today's counterexample; names `fixedBy` | Flips when fixed; the fixing change updates the entry |
| `witness` | A knob or seed that must keep failing   | Guards against vacuous properties                     |
| `limit`   | A ruled limit                           | Changes only with a new ruling                        |

A changed verdict fails the run until `expected.json` changes in the same change. A configuration file with no entry fails too.

A violating configuration holds exactly one expected-violated property, because TLC stops at the first violation and leaves the rest unchecked. A passing configuration may hold many.

**Why**: A counterexample nobody recorded is either forgotten or silently fixed; a recorded verdict turns both into a failing run that names the change.

CORRECT:

```json
{
  "AttachGeneration.reuse.cfg": {
    "tier": "pr",
    "expect": { "violated": "NoReuseOfClosingLauncher" },
    "kind": "witness",
    "ref": "L6 N2"
  },
  "AttachGeneration.fixed.cfg": { "tier": "pr", "expect": "pass" }
}
```

INCORRECT:

```text
\* one violating configuration checking two invariants: the second is never evaluated
INVARIANT NoStaleReleaseAcceptedAtStart NoStaleReleaseDeletesNewEpoch
```

### 5. Liveness Names Its Quiescence

Liveness configurations use no `SYMMETRY`, and fairness applies only to actions of live processes. Every liveness property names a quiescence predicate over its spec's variables. A simulator scenario's `done()` is the conjunction of the predicates of the properties it exercises, and a scenario that ends `no-progress` or `step-cap` with `done()` false fails. Trace templates check the predicate as a postcondition on traces the simulator marks complete.

**Why**: Without the predicate, a wait that no one ever answers looks like a finished run.

### 6. Run Through the Runner, Bounded

Run models only through `formal:*` Nx targets or `node tools/formal/src/cli.ts`. The runner gives each JVM a 1 GB heap, two workers and a watchdog (300 s in the pull-request tier, 900 s nightly), runs at most two JVMs at once, refuses to start below 3 GiB free disk, puts `-metadir` under `node_modules/.cache/formal/tlc/`, and passes `-noGenerateSpecTE`. Verdicts come from TLC's text, never from its exit code alone; unreadable output is an error, never a pass.

TLC is the judge of every specification: `formal:tla` and `formal:nightly:check` run it in the merge queue whenever a specification, the runner or a pinned tool changes. `FORMAL_CHECKER=tlx` selects tlx, which repeats a recorded verdict in seconds, and only a run over specifications TLC has already judged may set it in CI (the release gate). tlx never decides against the record: a configuration it refuses, cannot finish within 300 s or answers with any other verdict runs on TLC in the same check. A configuration tlx cannot handle carries `"checker": "tlc"` in `expected.json`. Never record a verdict only tlx gave.

**Why**: An unbounded TLC run filled the disk in spike S1, and `-cleanup` deletes the whole `./states` directory, other models' runs included. tlx is young and does not read all of TLA+, so its agreement with a recorded verdict is a repeat, and its disagreement is a question for TLC.

CORRECT:

```bash
pnpm nx run host:formal:tla
```

INCORRECT:

```bash
java -cp tla2tools.jar tlc2.TLC -cleanup AttachGeneration.tla   # -cleanup deletes ./states wholesale
```

| Tier    | Target           | Budget                 | Contents                                                                                |
| ------- | ---------------- | ---------------------- | --------------------------------------------------------------------------------------- |
| Node    | `test`           | ≤ 15 s added per owner | Replay, walk, totality, drift, differential against goldens, committed simulator traces |
| Java    | `formal:tla`     | ≤ 3 min per target     | SANY, pull-request configurations, graph staleness, logs and committed traces           |
| Lean    | `formal:lean`    | ≤ 60 s                 | Build, no `sorry`, axiom allowlist, goldens current                                     |
| Field   | `formal:logs`    | ≤ 3 min                | Every captured `events.jsonl`                                                           |
| Nightly | `formal:nightly` | ≤ 45 min in total      | Liveness, wide scopes, Apalache, fresh seeds, mutant matrices                           |

The Java budget is per target, because an owner with several model families splits them into parallel targets. When every TLA+ directory of an owner is a family below `specs/` (`specs/record-sync/`), the formal plugin gives each family its own `formal:tla:<family>` target, and the owner's `formal:tla` only depends on them. CI deals the family targets to parallel runners. Keep each family within 3 minutes; when one outgrows it, narrow its `pr` configurations and move the wider bounds to the nightly tier. `agent-host`'s single `formal:tla` (about 400 s on a CI runner, its specs at `specs/` itself) predates the split and is over the budget until it moves into families or trims its `pr` configurations.

### 7. Generated Files Are Committed and Checked

Suites, graphs, drift manifests, goldens and generated Lean are committed, canonically sorted and at most 1 MB each. The tier that can regenerate a file fails when the committed copy is stale; JSON is compared by value, because the commit hook reformats it. Regenerate with `formal update`.

**Why**: A reviewer sees a behaviour change as a diff to a committed file, and a stale file fails in the tier that can regenerate it rather than in the tier that reads it.

### 8. Trace and Log Fields Are TLC-Readable

Fields a spec reads are strings, booleans or 32-bit integers. Validation reads a sanitized copy: `null` becomes `"null"`, and a number that is not a 32-bit integer becomes a string. Trace lines are flat NDJSON objects written at release points, one per step, carrying `t`, `kind`, the handling machine's `version` and the state the spec cannot infer. A machine step's `kind` is its microstep's `meta.tla`.

**Why**: TLC's JSON reader refuses `null`, reads `0.5` as `0` and wraps 64-bit integers; inspection order is not causal order.

### 9. Lean Uses the Core Only

Lean files import `Init` and `Std` only: no Mathlib or Lake but as below, and never `sorry` or `native_decide`. Axioms stay within `propext`, `Quot.sound` and `Classical.choice`. A counterexample is a `decide` theorem.

State a theorem over integers or rationals where that says what is meant; `Init` has both. One that needs the real numbers, such as a derivative or a distance between curved surfaces, may use Mathlib under these conditions:

- It sits in a Lake project of its own, `mathlib/` beside the owner's `specs/`, with `lean-toolchain`, the Mathlib commit and `lake-manifest.json` committed. It uses Mathlib's prebuilt cache; CI never builds Mathlib.
- A workflow of its own checks it when the folder changes and once a week. `formal:lean`, the app's checks and the release gate never need it.
- The bans and the axiom list above hold there too, with `#print axioms` for each main theorem.
- Nothing that ships is generated from it or compared with it. When such a theorem justifies a check the app runs, the checker is proved with Kani or in the core setup, and the theorem says why passing it means the claim.

**Why**: The core setup checks in seconds with one pinned download, so every pull request can afford it. Mathlib is large, and a rule the code runs must not wait for it. `native_decide` trusts the compiler instead of the kernel.

### 10. Differential Tests Compare With Goldens

TypeScript is compared with committed Lean goldens in the Node tier; the Lean tier regenerates them. A known mismatch is `it.fails` naming its defect. Nightly seeds are fresh and printed for replay. Every mutant in `mutants.json` must be caught, and a mutant whose `find` no longer matches fails as stale.

**Why**: Goldens make the model the oracle for the TypeScript on every pull request, without Lean installed; mutants prove the comparison can fail.

### 11. Pinned Tools, Visible Skips

Every tool is pinned by URL and sha256 in `tools/formal/toolchain.lock`, and `formal setup` refuses other bytes. Tools live under `node_modules/.cache/formal/`, never in `pnpm install`. An absent tool prints `SKIPPED <target>: …; run pnpm nx run formal:setup` and exits 0 locally and 1 when `CI` is set.

**Why**: The rolling TLC release tag has already served different bytes under the same URL; a pinned hash makes that a setup failure instead of a changed verdict, and a skip that exits 0 in CI would be a gate that checked nothing.

### 12. The Drift Gate Forces a Model Review

A spec tied to a machine, a seam or a code path has `<Module>/drift.json`: the machine alphabet, each machine's `version`, table hashes, each transition's `meta.tla`, and the spec hashes. The owner's Node-tier test fails when the manifest is stale or when a transition names an action the spec does not define. `formal update` refuses to rewrite a manifest whose alphabet, tables or actions moved while no spec file did, or whose alphabet moved while no machine's `version` did.

Code slices the spec describes without an alphabet of their own are `reviewed` sources, acknowledged in `<Module>/reviews/` rather than pinned in the manifest. A change to one adds a new file, `<Module>/reviews/<yyyy-mm-dd>-<slug>.md`: a note saying what changed and why the model still holds (or how it changed with it), and a `sha256` block of `<sha256>  <path>` lines. A source passes while any review records its current hash, and the failing test prints the file to add with its block. Never edit an earlier review, never write the note into the `.tla` or the family's README, and never type the hashes by hand: write the note with an empty `sha256` block and `FORMAL_UPDATE=1` fills it, or paste the block the failure printed.

**Why**: A machine whose alphabet changes without its spec changing is the drift the models exist to stop; a stale manifest is the cheapest place to catch it. One new file per acknowledgement keeps the review while two changes to different sources merge on GitHub's server, which runs no custom merge driver; two changes to one source still need a review of the merged text.

CORRECT (`MessageQueue/reviews/2026-11-27-outbox-gate-copy.md`):

````markdown
The outbox gate's refusal copy changed; Prepare and Deliver keep their guards, so no action changes.

```sha256
62beff863c58f9531c819c673f826cad869aa1bddda939c43aceff45faab2511  apps/ui/app/services/outbox-gate.ts
```
````

INCORRECT:

```text
\* Outbox gate copy (2026-11-27): no action or verdict changes.   <- a note above EXTENDS, then a re-pinned drift.json
```

A manifest that still pins `sources` predates reviews; its owner test passes them as `sources` until it moves them. `formal review-notes [--slug <slug>] <path/to/Module.tla>` moves the notes above `EXTENDS` and a manifest's `sources` pins into a review. It skips notes an earlier review already holds, so it also converts a late old-format pin after a rebase: take `main`'s `drift.json`, keep the note above `EXTENDS`, run it with the change's slug, then fill the hashes with `FORMAL_UPDATE=1`.

### 13. Outputs Stay Out of the Root

Scratch and toolchains go under `node_modules/.cache/formal/`, reports under `out/reports/formal/<projectRoot>/`, captured logs under `out/test-results/chat-logs/<project>/` and simulator traces under `out/test-results/seam-traces/<project>/`.

**Why**: Anything written at the workspace root fails `validate-workspace-root`, and `out/` and `node_modules/.cache/` are already ignored by Git.

### 14. Kani Proves the Source That Ships

Harnesses sit in the crate (`src/proofs.rs` under `#[cfg(kani)]`) or in a proofs crate that includes the same files with `#[path]`. Never prove a copy.

- Prove an invariant by induction where there is a state: it holds at the start, and every step from any state that satisfies it keeps it. A harness that only replays a fixed sequence is a unit test.
- `kani::assume` states a precondition the caller guarantees; name who guarantees it. Never narrow an assumption, lower a bound or delete a harness to make a proof pass.
- Keep unwinding assertions on. Give the bound in the harness's comment, and why larger inputs behave the same or what else covers them.
- Show that a harness can fail: plant the mistake it guards against once, see it fail, and say so in the pull request. `kani::cover!` shows that its assumptions leave something to check.
- CI pins `kani-verifier` 0.69.0 and runs `cargo kani -j --output-format=terse` on every pull request that changes the crate.

**Why**: A proof of a copy, or one whose assumptions exclude every state, passes whatever the code does.

### 15. Every Rust Crate States Its Proof

Each `Cargo.toml` has a `proofs.json` beside it, which `pnpm nx run scripts:validate-proofs` checks on every pull request:

| Key           | Meaning                                                                            | What is checked                                                                                                   |
| ------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `kani`        | Folder where `cargo kani` runs, from the crate                                     | It holds harnesses, and a workflow step runs `cargo kani` there                                                   |
| `lean`        | Folder of the Lean model the crate is generated from or compared with              | `formal:lean` finds it: below a project's `specs/`, with `lean-toolchain` and a `lean` section in `expected.json` |
| `open`        | What is not proved yet, and what checks it until then                              | It is not empty                                                                                                   |
| `none`        | Why there is nothing to prove: a build tool, a harness, a comparison program       | It is not empty and stands alone                                                                                  |
| `unitTests`   | How many `#[test]` functions the crate still has; absent means 0                   | The crate has exactly that many. Lower it when one goes. A reviewer refuses a change that raises it               |
| `conformance` | List of files whose `#[test]` functions replay a model or compare with its goldens | Each holds a test of this crate. They are not counted as unit tests                                               |

A crate may have `kani` or `lean` and also `open`, for the part they do not reach. A new crate starts with `kani` or `lean`, not with `open` alone.

**Why**: The runner finds a TLA+ or Lean folder that nobody checks, but a Rust crate without proofs looks like any other. The file makes the gap visible and stops unit tests from filling it.

CORRECT:

```json
{ "kani": "." }
```

INCORRECT:

```text
{ "open": "Proofs follow later.", "unitTests": 12 }   <- was 9
```

## Anti-Patterns

- A unit test for logic a proof could cover, or a proof deferred to a later pull request.
- A decision left inside a request handler, view or effect, where no tool can reach it.
- A bug fixed without the property it broke.
- A spec generated from a machine config.
- A property checked only in a configuration that violates another property.
- `native_decide`, `sorry`, or a Lean import beyond `Init` and `Std` outside a `mathlib/` project.
- `getSimplePaths` on a dense region, `toDirectedGraph`, or random simulation as the source of implementation paths; use shortest paths.
- Trace order taken from inspection time rather than release points.
- A gate that parsed nothing and passed.

## Summary Checklist

- [ ] New or changed logic is a pure rule with a proof, by the tool the table names, and no unit test stands in for it
- [ ] The pull request says what was proved, for which bounds and under which assumptions
- [ ] A new or changed Rust crate passes `pnpm nx run scripts:validate-proofs`
- [ ] The spec landed before the code, with today's counterexample recorded
- [ ] Every configuration has an `expected.json` entry with a tier, and every non-pass entry a `kind`
- [ ] Each violating configuration checks exactly one property
- [ ] Liveness properties name their quiescence predicate
- [ ] Generated files are regenerated and committed
- [ ] `drift.json` is current, the spec was touched with the alphabet, and each changed reviewed source has a new review
- [ ] `pnpm nx run <project>:formal:tla` passes locally or reports `SKIPPED`

## References

- Research: `docs/research/agent-substrate-formal-methods-blueprint.md`
- Related: `docs/policy/testing-policy.md`, `docs/policy/xstate-policy.md`, `docs/policy/tool-output-location-policy.md`
