# Handoff: commands and measured questions without a language model

Unfinished. It follows #4067, which changes parameters by words and is merged. A request that is one thing the app can do or say by itself is answered on the device: "undo", "dark mode", "open the vase", "how tall is it?", "where is the handle?".

## Decided, and why

- **The same decision model** (`Packages/Decider`, 18 MB) reads these too, so nothing is added to the download. There is one weights file, and a training run replaces it whole.
- **Two questions at most.** `core/src/errand.rs` lists 26 things and offers only what is possible at the moment. Undo needs an open project, for example. A second question picks the part, project or parameter. The last option is always "none of these".
- **The model writes nothing.** Numbers in an answer come from the built model.
- **Same limits as a quick change** (`is_sure`): 0.8 for what is meant, 0.7 for the detail. Over 14 words, or with a number in them, a request goes to the assistant. Names of parts and projects may hold numbers.
- **Order:** quick change, then errand, then the choice of model.
- **Every errand can be taken back or done again.** The card offers "Ask the assistant", which also reverses an undo that was read wrongly.
- **Hiding a part and moving the camera closer are left out**, because the app has neither yet. A part is selected, which highlights it.
- **Weight** is the volume at the density of PLA, 1.24 g/cm³, and the sentence says "printed solid".

## Checked

- The core passes `cargo check` on this branch, and `scripts/lint.sh` passes.
- A trial of 8 minutes, starting from the full-precision form of the merged weights, with 3,500 made-up requests: of 300 requests written by hand, 224 right, 66 left to the assistant without need, 10 wrong. This was before the last round of training text.

## Only stated

- **The Swift code has never been compiled**, and no screen was photographed. The `errand` view in `App/App/Demo.swift` and its checks in `scripts/screens.sh` have never run.
- The weights on this branch are those of #4067 and **have not been trained for these questions**. Do not merge it like this: the app would ask an untrained model.
- The newest training text was in a second trial that was stopped halfway, so it has no score.
- `train.py` was rewritten to take any number of sets and has not been run since.
- No new rule was proved. The errands rely on `is_sure`, which is.
- Time on a phone with up to 27 options is not measured. A request that goes to the assistant waits for both readings, at most 1.5 seconds each.

## The files

- `core/src/errand.rs`, `App/Agent/QuickErrand.swift`: the questions, and what is done with the answers.
- `core/src/inspect.rs`: `Inspection.volume` is new.
- `App/Agent/AgentSession.swift`: `run(_:)`, `canAskInstead`, `askInstead()`.
- `Packages/Decider/training/errands.txt`: 373 requests written by hand before the training text. The first four places were looked at while that text was improved, and the next three only counted. **The last two, `music box` and `garden table`, have never been asked.** Keep them for the final score.
- `errands.py` makes the training text, and `errands.jsonl` is the hand-written set for `decide`. Both read the core's words through `core/examples/adjust.rs`.

## Agreed with other work

- The choice of kernel (branch `claude/project-thread-mwmtxj`) uses the same weights. It brings `kernels.py` with `questions(n)` and `kernels.jsonl`, and does not touch `decider.safetensors`. One training run was to cover both.

## Next

1. Build the app, and correct what the compiler finds.
2. Train everything together, from the published base model and not from the four-bit file:

   ```sh
   python train.py cross-encoder/ettin-reranker-32m-v1 out 1 4 5e-5 data=9000 public=6000 adjust=13000 errands=11000 kernels=6000
   python convert.py out ../Sources/Decider/decider.safetensors 4
   ```

   On four cores it should take about an hour and a half, by the speed of the trials. Leave `kernels` out until its file is there.

3. Accept it only if the older sets hold: at least 100 of 110 in `requests.jsonl` and 280 of 325 in `adjustments.jsonl`. Wrong errands matter more than those left to the assistant.
4. Ask the last two places once, at four bits. Add `errands.jsonl` with its `--least` to `rev-zero-decider.yml`.
5. Update `docs/decider.md`, the command in `training/README.md`, and decisions D168 and D169 in `docs/decisions/small-models.md`, which are kept free for this.
6. Look at the `errand` screen in light, dark and large text.

Pages to read first: `AGENTS.md`, `docs/decider.md`, `docs/decisions/small-models.md` (D165 to D167).
