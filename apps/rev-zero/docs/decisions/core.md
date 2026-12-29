# Decisions: one core

## D300: Every decision is made in the core, and a search refuses one made elsewhere

The owner asked for one core with everything that is decided, proved by machine, and for each platform a small interface that shows its facts and passes on what the person does. So a new rule goes into `core/src/protocol/` with its proofs, whatever screen needs it.

`scripts/lint.sh` holds to this what a search can:

- **No new Swift file of decisions.** A file that imports neither an interface framework nor a service of the system draws nothing and carries nothing out, so all it can do is decide. Those that were there before are in `scripts/logic.txt`. The list only gets shorter: CI compares it with the commit before.
- **No rule without a proof.** Its proofs are in a file of the same name, or its first lines name the place.

A search cannot see a decision inside a view. Whoever reads a change looks for that: an `if` over the state of the work, rather than over what is drawn, belongs in the core.

What a shell keeps: views, input, and what carries out an effect, such as the network, the disk, keys, sound and the graphics processor. It reports what came of it and draws no conclusion.

## D301: The core compiles for every system in every change

A Mac, Android and Windows, without Replicad, which needs a script engine for each. It is a check of a few minutes on Linux, so a call that only one system has is found on the day it is written. Two are needed and stand alone in `core/src/git/disk.rs`.
