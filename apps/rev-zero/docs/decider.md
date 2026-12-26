# Quick decisions on the phone

`Packages/Decider` answers small questions with likelihoods instead of text, in one pass, as TypeSafe's Jev does. Jev is a closed service, so this is not Jev and holds nothing of it.

```swift
let decision = try await Decider.shared.choose(
    "What does the person want?", about: words,
    among: [Option("print", "Send it to a printer."), Option("change", "Change the model.")])
decision.best          // "change"
decision.likelihoods   // [0.03, 0.97]
```

`level` reads the answer as a place on a scale, when the options were its steps. `isTrue(_:about:)` says how likely a statement is, going by a text. The simulator throws `unavailable`, so every use needs an answer for when there is none.

## What uses it

`App/Agent/Router.swift` asks how much work a request is: quick, standard or demanding. `demand` and `pick_model` in `core/src/protocol/choice.rs` turn that into a model, from the `routes` in `content/pack.json`.

`App/Agent/QuickChange.swift` goes first. It asks which parameter each part of a request means, or none, and then which way that parameter goes. `core/src/adjust.rs` writes both questions, reads the numbers and units from the words, and works the value out; `is_sure`, `fit` and `quick_step` in `core/src/protocol/adjust.rs` decide whether it may be used. When any part is unclear the assistant gets the whole request, and `Router` picks its model.

`App/Agent/QuickCommand.swift` comes second, for a request that is no change of values. It asks which command it is, out of what the app can do and measure, and then which part, value or project is named. `core/src/command.rs` writes the questions, finds a new name in the words and writes the answer from the measured model; `may_run` and `answer_holds` in `core/src/protocol/command.rs` decide whether it may be used. Both readings together take at most 1.5 seconds before the assistant gets the request.

`App/Agent/KernelChoice.swift` asks, while the kernel is on Auto and no model is open, whether a new model is best made from simple solids or as an exact shape. `making` in `core/src/protocol/kernel.rs` wants 85 chances in a hundred; otherwise the assistant chooses, as it does when the person names a kernel. `making_to_explain` says whose guide goes along with the request.

To use them from somewhere else, such as a voice or another agent, call `QuickChange.reading(of:in:)` or `QuickCommand.reading(of:in:within:)`. They change nothing: they return the values to set or the command, or `nil`.

## The model

|                               |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starts from                   | [ettin-reranker-32m-v1](https://huggingface.co/cross-encoder/ettin-reranker-32m-v1) (Apache 2.0), on [ettin-encoder-32m](https://huggingface.co/jhu-clsp/ettin-encoder-32m) (MIT)                                                                                                                                                                                                                                                                                                                                                                                                       |
| Trained on                    | 12,000 Rev0 requests put together from lists in `training/data.py`, 13,000 parameter requests from `training/adjust.py`, 12,000 commands and questions about the model from `training/commands.py`, 4,500 requests for new models from `training/kernel_choice.py`, and 6,000 questions from MASSIVE (CC BY 4.0), Banking77 (CC BY 4.0) and MultiNLI, so that it stays a general decider. No request of a real person. Two runs without the new models were averaged; a third went on from there with all of it in smaller shares, and the weights are the average of two of its states |
| Size                          | 32 million weights at four bits, 18.3 MB with its tokenizer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Rev0 requests                 | 110 written by hand before the training text: 102 right at four bits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Parameters, commands, kernels | See below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Other questions               | 86% right on 300 public questions it did not see, in full precision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Before training it was right on a third of the requests. Laya and THX-01, the open models closest to Jev, are 843 MB and 644 MB as published and were left out for their size; how well they answer here was not measured.

## Changes to parameters

These were written by hand, for twelve models, and answered at four bits with the core's reader and the limits the app uses. Only the first five models were looked at while the training text was improved. The last three were written after it was finished and asked once.

| Models     | Requests | Right | Left to the assistant without need | Wrong |
| ---------- | -------- | ----- | ---------------------------------- | ----- |
| First five | 131      | 114   | 17                                 | 0     |
| Next four  | 91       | 82    | 8                                  | 1     |
| Last three | 54       | 48    | 6                                  | 0     |

A request that only the assistant can do counts as right when it is left to the assistant. Of the 145 that are only a change of values, 31 were left to it. The mistake is “make it taller” for a lamp, which grew its shade. All are in English and by one writer.

## Commands and questions about the model

Measured in the same way. The first four models were looked at while the training text was improved. The last two were written after it was finished and asked once.

| Models     | Requests | Right | Left to the assistant without need | Wrong |
| ---------- | -------- | ----- | ---------------------------------- | ----- |
| First four | 231      | 218   | 11                                 | 2     |
| Last two   | 70       | 62    | 8                                  | 0     |

The two mistakes are “how much water does it hold?”, answered with the plastic it takes, and “rename the tray to box”, which renamed the project.

## Which kernel makes a new model

Two sets were written by hand. The first was looked at while the training text was improved, the second was kept for measuring. The limit of 85 in a hundred was chosen from these scores, and so were the weights, among six averages of saved states. Both sets are therefore a little kinder than new requests would be.

| Set    | Requests | Right by the likeliest answer | Decided by the rule | Decided wrongly |
| ------ | -------- | ----------------------------- | ------------------- | --------------- |
| First  | 90       | 82                            | 47                  | 0               |
| Second | 80       | 65                            | 33                  | 3               |

130 of the 170 ask for a new model. The phone decides six in ten of these, and the assistant chooses for the rest as before. The three mistakes are a tiny house with a removable roof, made as an exact shape; a gearbox shaft with bearing seats, made in OpenSCAD; and “could a machine shop work with your files?”, which asks for no model, so it only costs one guide. That exact shapes come out better for the requests counted as exact was not measured.

## Measure it

The `decide` tool runs the app's own code on a Mac, and CI runs it when the package changes:

```sh
cd Packages/Decider
xcodebuild build -scheme decide -destination 'platform=macOS' -configuration Release -derivedDataPath build
build/Build/Products/Release/decide --least 102 < training/requests.jsonl
build/Build/Products/Release/decide --least 280 < training/adjustments.jsonl   # its likeliest answers alone, 325 questions
build/Build/Products/Release/decide --least 320 < training/commands.jsonl      # the same, 350 questions
build/Build/Products/Release/decide --least 140 < training/kernel_choice.jsonl # the same, 170 questions
```

On the build machine half of the decisions took under 39 ms. The tool took 122 MB at its peak, MLX included. Getting ready the first time took 7 seconds, while the shaders were compiled, so a request waits at most 0.6 seconds and then counts as ordinary work.

Only a phone can say what it costs there. The log line of the category `router` has the likelihoods and the time of each decision.
