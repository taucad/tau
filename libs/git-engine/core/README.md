# tau-git-engine

Git's bytes in Rust, without I/O: the caller owns files, network and storage. The server and Rev0 share it. The rules
of saving and pushing are not here; they are proved in Lean and generated ([git-engine](../README.md)).

| To                                  | Use                                                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Take in a pack from the network     | `pack::Ingest`. Names and checks every object, completes a thin pack, writes the index, and lists the names that lead out of the pack |
| Read objects                        | `pack::Pack` or `pack::Packs`, then `Objects::read`. The hash is checked every time                                                   |
| Look up many names at once          | `pack::find_many`                                                                                                                     |
| Go through what an object refers to | `object::links`                                                                                                                       |
| Save a change                       | `tree::edit`, `commit::Draft`, `commit::sign`, then `pack::build`                                                                     |
| See what changed                    | `tree::changes`                                                                                                                       |
| Know whether a branch may move      | `history::contains`                                                                                                                   |
| Know what to send                   | `history::missing`, then `pack::build`                                                                                                |
| Answer a fetch from stored packs    | `pack::join`. Copies compressed bytes                                                                                                 |
| Make one small pack of many saves   | `pack::tidy`. Works out the deltas again; `pack::join` where that is too large                                                        |
| Get SHA-256 names                   | `names256::Names`                                                                                                                     |

## What is checked, and how

- **Proved with Kani, for every input of a bounded size** (`src/proofs.rs`): reading entry headers, delta instructions
  and tree entries never panics; what is written reads back the same; the order of a tree is a strict order.
- **Compared with stock Git** (`scripts/check.sh`): indexes are byte for byte the same, Git accepts every pack made
  here, and tree changes, ancestry and SHA-256 names agree. Damaged packs are refused without a crash.
- **At run time:** every object read from a pack is hashed again, and every delta is tried before it is written.
- **Not proved:** SHA-1, SHA-256, zlib, and the parts that put these pieces together. Unsafe code is forbidden in
  this crate, though not in its dependencies.

Not supported: SHA-256 repositories, following submodules, and SHA-256 names for commits with headers Git does not
define (Git refuses those too).

```sh
cargo clippy --all-targets -- -D warnings
cargo kani
scripts/check.sh                                          # against this repository
cargo run --release --example speed -- <repository>       # next to Git's own times
```
