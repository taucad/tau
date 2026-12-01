# Flake review

Review mode of [SKILL.md](SKILL.md): an independent session decides whether one flake fix or retraction may land. Read SKILL.md's "Before anything else", "GitHub access" and "Labels" first; they apply here unchanged. The reviewer's authority is testing policy § 16.5. It never edits the pull request's branch.

## 0. Gate

Stop with the one-line report, changing nothing, when either holds:

- `flake-review.yml` is not on `main`. Without it no verdict can be attested:

  ```bash
  gh api 'repos/taucad/tau/contents/.github/workflows/flake-review.yml?ref=main' --jq .path
  ```

  A 404 means stop: `flake review: no pull request processed (flake-review.yml is not on main)`.

- No open pull request is labelled `flake:awaiting-review`.

## 1. Select

Take the oldest open pull request labelled `flake:awaiting-review`, and only that one:

```bash
gh api 'repos/taucad/tau/issues?labels=flake:awaiting-review&state=open&sort=created&direction=asc&per_page=100' \
  --jq '.[] | select(.pull_request) | {number, created_at, title}'
```

## 2. Refuse your own work

Read every commit message and the body of the pull request:

```bash
gh api 'repos/taucad/tau/pulls/<n>/commits?per_page=100' --jq '.[] | {sha, message: .commit.message}'
gh api repos/taucad/tau/pulls/<n> --jq '{head: .head.sha, ref: .head.ref, body}'
```

- If this session's URL appears in any `Claude-Session:` trailer or in the body, refuse: change nothing and take no other pull request in this run. Report `flake review #<n>: refused (own fix)`. Another session reviews it.
- If any commit has no `Claude-Session:` trailer, independence cannot be shown. Reject (step 6) with that finding.

## 3. Read

1. The owner issue the body references: its event table, first errors, claim and run markers.
2. The whole diff: `gh api repos/taucad/tau/pulls/<n> -H 'Accept: application/vnd.github.diff'`.
3. The cited before and after reports. Download each artifact and read the rows yourself, by the rules of [evidence.md](evidence.md#reading-the-report). Recompute the bound from `k`, `m` and `n` in the reports; never trust the body's arithmetic.

## 4. Decide

Approve only when every line holds:

- The reports are valid: no `missing`, every requested variant counted, the after-run not truncated, and the after-run's `sha` is the pull request's current head.
- Reproduced fix: the before-run shows `k ≥ 1`; the after-run shows `n` passes and zero failures in the same variant, with `n ≥ 100` and `(1 − k/m)ⁿ ≤ 0.01`.
- Unreproduced fix: at least 300 counted attempts across `repeat`, `suite` and `shuffle` with zero failures before, and the same after; the body says the mechanism is an argument.
- Retraction: the diff changes only `retractions` in `scripts/src/flake-ledger.json`; the entry names the test, the event kinds, a cut-off time, the reason and the issue; the body names the artefact's mechanism and the commit that fixed the recorder; the cut-off does not swallow events from after that commit.
- The mechanism explains the first errors recorded on the issue.
- The change is the minimum that removes the mechanism.
- No assertion lost meaning, and none of the forbidden transformations of § 16.5 appears (SKILL.md, step 5).
- A tolerance or timeout change is justified by a measured p99 on a `Timeout-budget:` line.
- A product-code change is at the cause, not around it.
- `validate-flake-fix` is green on the head commit.

If the pull request is a **human-only case** (SKILL.md), neither approve nor reject. Post the reason on the owner issue in the escalation shape, set the issue to `flake:needs-operator`, remove `flake:awaiting-review` from the issue and the pull request, and report. The commonest case here is product code in a money, data-integrity or security-boundary area.

## 5. Attest

Dispatch `flake-review.yml` with the verdict. It re-checks the scope, the head, the session's independence and the evidence from `main`, and writes the attestation as `github-actions[bot]`. An agent cannot write that comment.

```bash
gh api -X POST repos/taucad/tau/actions/workflows/flake-review.yml/dispatches \
  -f ref=main \
  -f 'inputs[pull]=<n>' \
  -f 'inputs[head_sha]=<the head sha you reviewed>' \
  -f 'inputs[verdict]=<approve|reject>' \
  -f 'inputs[session]=<this session URL>' \
  -f 'inputs[before_run]=<flake-repro run id, blank for a retraction>' \
  -f 'inputs[after_run]=<flake-repro run id, blank for a retraction>' \
  -f 'inputs[summary]=<two or three sentences: what was checked and the recomputed bound>'
```

Wait for the run in a background loop. If the workflow refuses (the run fails), read why. A stale head means review the new head in a later run. An evidence defect the review missed is a rejection. Never work around a refusal.

## 6. Route

**Approve**, after the workflow's `<!-- flake-review: verdict=approve sha=<head> session=<url> -->` comment exists:

1. Add `flake:reviewed` to the pull request. This label event re-runs `validate-flake-review`.
2. Wait until `validate-flake-review` is green on the head commit, then enable auto-merge: `gh api -X PUT repos/taucad/tau/pulls/<n>/ccr/auto_merge -f merge_method=squash`. Never merge directly.
3. Remove `flake:awaiting-review` from the issue and the pull request; set the issue to `flake:verifying`.

The author's session is gone, so do not wait for the merge. A push after approval turns the check red again by design; the pull request then needs a new review.

**Reject:**

1. Comment the findings on the pull request: each with the evidence and what would change the verdict.
2. Remove `flake:awaiting-review` from the issue and the pull request.
3. Read the issue's newest claim marker. With `attempt=1`, set the issue to `flake:attempt-2`. With `attempt=2`, post the full record on the issue and set `flake:needs-operator`: a second rejection is a human-only case.

Leave the rejected pull request open for the next attempt to rework or close.

## 7. Report

End the session with exactly one line:

```text
flake review #<pull> (issue #<issue>): <approved|rejected|refused|escalated>; <reason in a few words>
```
