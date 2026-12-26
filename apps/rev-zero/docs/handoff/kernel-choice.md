# Handoff: choosing the kernel on the device

Unfinished work, stopped on 2026-12-26 at the owner's word. Delete this page when the work lands.

**Aim.** While the kernel is on Auto, the small decision model on the phone picks OpenSCAD or exact shapes (Replicad) for a new model, in place of the language model. When it is unsure, everything stays as it was. This is item S6 of the program charter.

## State

| Piece | Where | State |
| --- | --- | --- |
| The question and its three answers | `App/Agent/KernelChoice.swift` | Written, never compiled |
| Asking it, and which guides go along | `App/Agent/AgentSession.swift`, `App/App/AppModel.swift` | Written, never compiled |
| The rules `making` and `making_to_explain` | `core/src/protocol.rs` | `cargo check` passes |
| Their proofs | `core/proofs/src/lib.rs` | Pass in Kani |
| A scripted answer in the simulator, and the line CI looks for | `App/App/Demo.swift`, `scripts/screens.sh` | Written, never run |
| 90 requests written by hand | `Packages/Decider/training/kernel_choice.txt`, and as questions in `kernel_choice.jsonl` | Done |
| Training text | `Packages/Decider/training/kernel_choice.py` | Written; no finished training run |
| Decision D175, and the page on the decider | `docs/charter.md`, `docs/decider.md` | Written |

The branch starts from the head of #4067 before it was merged, so it needs the trunk merged in. There is no pull request. `decider.safetensors` is unchanged and **has not learned this question**: with this app code and those weights the answers mean nothing.

## Decided, and why

- **Three answers, not two:** solids, exact, or no new object. Otherwise "open my last project" would have to be one of the kernels.
- **What counts as exact** follows the rule already in the guide of `write_exact_model`: a STEP file, blended edges, an even hollow wall, a loft, a swept bar. Work for a machine shop, moulds and folded sheet metal were added. Everything else is OpenSCAD, which follows the parameters faster. That exact shapes really come out better for these was not measured.
- **800 of 1,000** for the chosen kernel and under 200 for the other. This was set before any scores were seen. Look at it again once the model is trained.
- **The choice is advice.** No tool is refused because of it. A wrong choice must not stop the assistant.
- **Only the guide of the other kernel is left out**: the exact guide for OpenSCAD, the BOSL2 guide for exact. It returns as soon as the open model is made another way.
- **The instructions are now two blocks**, each with its own cache mark. The first is the same for every request, so the choice does not empty the provider's cache.
- **A request with pictures is not asked about**, because its words do not show the picture. An existing model keeps its kernel, and a kernel the person picked is never overruled.
- **It runs beside the choice of a model**, with the same limit of 0.6 seconds.
- **The training files are not called `kernels.py`**: the `transformers` package imports a module of that name, and training then fails to start.

## Checked by machine, and only stated

Proved with Kani, by running the two harnesses on their own:

- `a_kernel_is_decided_only_when_nearly_certain`: OpenSCAD is decided only from 800 up and when it is the likelier one, the two kernels are treated alike, and more certainty never undecides.
- `the_open_model_is_always_explained`: the guide for the open model is never missing, and with nothing decided both go along.

`scripts/lint.sh` passed before the pages were written. The full set of proofs was not run on this branch.

Only stated: that the Swift compiles; that the simulator prints `kernel: solids`; that the provider's cache holds across the two blocks; that the model can learn the question; time and memory on a phone.

The trial training stopped at about step 250 of 312 and left no weights and no score. Before training, the source model had 49 of the 90 kernel requests right, and 37 of the 110 about the amount of work.

## Agreed with others

- **One shared training run.** `decider.safetensors` is one file for every use, and a run replaces all of it. Whoever extends #4067 does the next run, for this question together with app commands, measured questions and parts by name. This work supplies `questions(n)` and the hand-written set, and does not touch the weights. The two files had not been announced as ready.
- The earlier announcement named them `kernels.py` and `kernels.jsonl`. They are `kernel_choice.py` and `kernel_choice.jsonl`.
- The scores of the decisions already there must not fall: in CI, at least 100 of `requests.jsonl` and 280 of `adjustments.jsonl`.
- D175 to D177 are set aside for this work. Only D175 is used.

## Read

`AGENTS.md`, `docs/charter.md`, `docs/decider.md`, `Packages/Decider/training/README.md`, the assistant's guides in `content/pack.json`, the program charter (rulings, S1 to S10, gates, rules for parallel work), and the brief and known traps of its resumption file.

## Next

1. Merge the trunk into the branch.
2. Finish the trial, about 13 minutes on four cores with nothing beside it: `python kernel_choice_trial.py 3500 1500 <folder>` in `Packages/Decider/training`. It lists the hand-written requests that are wrong or under 800.
3. Improve the training text, without copying from `kernel_choice.txt`. If that set is looked at while doing so, write a second one to measure with.
4. Hand both files over for the shared run, and add `kernel_choice.questions` to `train.py`.
5. Add `kernel_choice.jsonl` to `.github/workflows/rev-zero-decider.yml` with a least score, and the result to `docs/decider.md`.
6. Open the pull request against `rev-zero`, read the simulator's pictures and log, and merge only with weights that know the question.
