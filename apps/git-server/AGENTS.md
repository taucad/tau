# Git server (`tau-git`)

Tau's API in Rust, which so far is its Git server. [The README](README.md) says what it does and how to run it, and `src/config.rs` lists its settings.

## How work is checked

- **Whatever this server decides is formally verified.** That holds for every new endpoint too. Add no unit test (`#[test]`).
- A handler reads the request, finds the facts, asks a rule and does what it says. It holds no decision itself.
- Where the rule goes: about Git, saving or links, in `libs/git-engine/specs/lean`, from which `tau-git-rules` is generated. Bounded work on bytes, names or requests, in a pure function here with a Kani harness beside it. What several servers, retries or crashes can do to each other, in TLA+ below `specs/`. [Which tool fits](../../docs/policy/formal-verification-policy.md#what-is-proved).
- Who may read or write is a decision like any other. Prove that nothing of a project is answered without a valid grant or link. Only `/health/*`, `/v1/members` and `/v1/dialect` are open to all, and they say nothing about a project.
- `proofs.json` states what is proved and what is open. The first harness here adds `"kani": "."` and a workflow job, as `git-core.yml` has.
- `scripts/check.sh` runs the server against a real bucket with stock Git, isomorphic-git and the API's own contract. A new endpoint joins it.

## Around it

- The stored form is shared with `apps/storage`: change both, or neither. Several servers may write one repository: the bucket refuses a write over a newer manifest, and the server that lost starts again from the new one.
- What is in memory or on disk is a copy. A write is done when the bucket has it.
- Unsafe code is denied. Warnings are errors.
- A change to settings, deployment or storage names updates the handbook: use `create-handbook`.
