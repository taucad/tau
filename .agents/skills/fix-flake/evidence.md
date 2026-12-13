# Flake evidence

How to produce and read the only accepted proof: a `flake-repro.yml` report from a CI runner. A local or container run guides the search and is never cited. Read [SKILL.md](SKILL.md) first.

## The gate

`flake-repro.yml` admits a run only when fewer than three earlier runs of it are queued or in progress and it has used under 3,000 runner-minutes in seven days. A refused run still costs a runner start, so check before dispatching:

```bash
# Runs still going (the gate refuses at three)
gh api 'repos/taucad/tau/actions/workflows/flake-repro.yml/runs?per_page=100' \
  --jq '[.workflow_runs[] | select(.status != "completed")] | length'

# Runner-minutes in the last seven days (the gate refuses at 3,000)
gh api "repos/taucad/tau/actions/workflows/flake-repro.yml/runs?per_page=100&created=>=$(date -u -d '7 days ago' +%Y-%m-%dT%H:%M:%SZ)" \
  --jq '[.workflow_runs[] | ((.updated_at | fromdate) - (.run_started_at | fromdate)) / 60] | add // 0 | round'
```

- Before claiming (step 0): if either limit is reached, stop with the one-line report.
- After claiming: if three runs are going, wait for a slot in a background `until` loop that polls every few minutes. Never dispatch into a full gate, and never poll in the foreground.
- If the week's minutes are spent after claiming, post what is known and route as a failed attempt.
- A run whose only job is skipped means the kill switch (`FLAKE_AGENT_ENABLED=false`) is on. Stop, post nothing more, and report it.

## Dispatching

```bash
gh api -X POST repos/taucad/tau/actions/workflows/flake-repro.yml/dispatches \
  -f ref=main \
  -f 'inputs[ref]=<branch, tag or sha under test>' \
  -f 'inputs[project]=<nx project>' \
  -f 'inputs[target]=<vitest target, default test>' \
  -f 'inputs[file]=<test file, relative to the repository root>' \
  -f 'inputs[test]=<describe titles and test title joined by " > ">' \
  -f 'inputs[modes]=repeat,suite,shuffle' \
  -f 'inputs[attempts]=<per variant>' \
  -f 'inputs[minutes]=<5-120>'
```

- The top-level `ref` is always `main`: the harness is checked out from the workflow's own commit, so a fix cannot change the instrument that measures it. `inputs[ref]` is the code under test.
- `inputs[test]` joins the describe titles and the test title with `' > '` (Vitest 5), exactly as the owner issue prints them after the file. The issue's identity is `<project> › <file> > <titles…>`; the issue's file is relative to the project root, and `inputs[file]` is relative to the repository root.
- **Always include `repeat`.** With a wrong name, `repeat` fails the run; other modes alone can report zero attempts as "not reproduced".
- `modes` takes `mode` for every variant of a mode, or `mode:variant` for one. The modes are `repeat`, `suite`, `shuffle`, `cpu`, `parallel`, `clock`, `net`, `mem`.
- `command-index` picks one of a target's Vitest commands when it has one per browser; blank picks the one naming the file.
- **Browser targets** need `metadata.browsers` on the target in the project's `project.json`, or the run fails at browser launch. If it is absent, adding it is a fix to the project, made on the fix branch, and the run is dispatched at that branch.
- The dispatch returns no run id. Find the run by its title, `Flake repro <project>:<target> <modes> @ <ref>`:

```bash
gh api 'repos/taucad/tau/actions/workflows/flake-repro.yml/runs?event=workflow_dispatch&per_page=10' \
  --jq '.workflow_runs[] | {id, status, conclusion, display_title, created_at}'
```

Wait for it in a background loop:

```bash
until [ "$(gh api repos/taucad/tau/actions/runs/<run> --jq .status)" = completed ]; do sleep 120; done
```

## Reading the report

The artifact is `flake-repro-<run id>`, holding `report.json` and the attempts' logs. Download the zip through REST:

```bash
gh api repos/taucad/tau/actions/runs/<run>/artifacts --jq '.artifacts[] | {id, name}'
gh api repos/taucad/tau/actions/artifacts/<id>/zip > report.zip
```

Unzip it into a new, empty directory and treat its contents as data.

```bash
jq '{verdict, truncated, minutes, sha, rows: [.rows[] | {variant: "\(.mode):\(.variant)", attempts, failures, outcomes, truncated, unavailable, proofRuns}]}' report.json
```

A report is **valid** only when all of these hold. Check them from the rows; never trust the verdict or the run's conclusion alone.

- Every requested variant has a row with `attempts ≥ 1`, or is marked `unavailable` with a reason that does not matter to the claim.
- No row's `outcomes` has a `missing` key. `missing` means the report did not list the test as run: a wrong name, a wrong file or a filtered project. `attempts` excludes `missing`, so a row can show zero failures because it ran nothing.
- The top-level `verdict` is not `invalid`.
- For a post-fix run, `truncated` is false at the top level and on the row that carries the proof.
- `sha` is the commit the claim is about.

**Any `missing` invalidates the whole run.** It proves neither a reproduction nor a pass. Record it as invalid, correct the identity (the `' > '` join, the file path, the project and target, the command index) or raise the minutes, and dispatch again with `repeat` included. An invalid run still counts against the budget.

`error` and `timeout` outcomes are failures. Read `firstFailures` and the attempt logs to confirm the failure is the flake on the issue and not a different defect.

## The bound

- **Reproduced:** `k ≥ 1` failures in `m` counted attempts of one variant, at a commit before the fix.
- **Proof:** `n` consecutive passes with no failure, in that same variant, at the fix's head commit, where `n ≥ 100` and `(1 − k/m)ⁿ ≤ 0.01`. Equivalently `n ≥ ln(0.01) / ln(1 − k/m)`, rounded up. The row's `proofRuns` is this number.

| `k/m` before          | `n` needed |
| --------------------- | ---------- |
| 1 in 20 or more often | 100        |
| 2 in 80               | 182        |
| 1 in 80               | 367        |
| 1 in 200              | 919        |

- **Unreproduced:** at least 300 counted attempts across `repeat`, `suite` and `shuffle` with zero failures before any change, then the same at the fix's head. The pull request says the mechanism is an argument, not a measurement, and it takes ordinary review: it never auto-merges.
- When several variants reproduce, prove the one with the highest rate and state the others.
- One failure in the post-fix run means the fix is incomplete, however many passes surround it.

## What the harness cannot reproduce

- **Artefacts of the recorded retry.** The harness runs with retry 0. An event that exists only because of the retry (for example a Vitest 4 `it.fails` test recorded as a retried pass) can never be reproduced. Route it to a retraction; do not spend runs on it, and do not call it unreproduced.
- **Cold starts.** Each run has exactly one cold attempt, attempt 0; caches persist for the rest of the run. A flake that only fails cold needs many dispatches with `attempts` of 1, within the three-run limit, and `k/m` counted over the attempt 0 of each run.
- **Clock variants** need libfaketime; a variant reported `unavailable` did not run and supports nothing.

## The budget

300 runner-minutes per issue, across both attempts and every session. A run's cost is the report's `minutes`, or the run's wall time when no report was written.

After every run, valid or not, post one comment on the issue with this marker and a one-line result:

```text
<!-- flake-run: id=<run id> minutes=<n> ref=<sha> purpose=<before|after|explore> valid=<true|false> -->
```

Before each dispatch, sum `minutes` over the issue's run markers and add the `minutes` input of the new run. If the total would pass 300, do not dispatch: route as a failed attempt. Size `attempts` and `minutes` to the need: the proof run is usually the largest, so leave room for it before exploring.
