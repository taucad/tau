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

During a spoken conversation `App/Voice/Heard.swift` asks before all of these whether the words were meant for the app or for somebody else in the room. `heeds` in `core/src/protocol/talk.rs` passes them over only at 97 chances in 100, and never twice in a row.

To use them from somewhere else, such as a voice or another agent, call `QuickChange.reading(of:in:)` or `QuickCommand.reading(of:in:within:)`. They change nothing: they return the values to set or the command, or `nil`.

## The model

|                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starts from          | [ettin-reranker-32m-v1](https://huggingface.co/cross-encoder/ettin-reranker-32m-v1) (Apache 2.0), on [ettin-encoder-32m](https://huggingface.co/jhu-clsp/ettin-encoder-32m) (MIT)                                                                                                                                                                                                                                                               |
| Trained on           | 12,000 Rev0 requests put together from lists in `training/data.py`, 13,000 parameter requests from `training/adjust.py`, 12,000 commands and questions about the model from `training/commands.py`, and 6,000 questions from MASSIVE (CC BY 4.0), Banking77 (CC BY 4.0) and MultiNLI, so that it stays a general decider. No request of a real person. The weights are the average of two such runs; the other had 9,000 of the first and third |
| Size                 | 32 million weights at four bits, 18.3 MB with its tokenizer                                                                                                                                                                                                                                                                                                                                                                                     |
| Rev0 requests        | 110 written by hand before the training text: 103 right at four bits. One run alone had 101                                                                                                                                                                                                                                                                                                                                                     |
| Parameters, commands | See below                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Other questions      | 85% right on 300 public questions it did not see, at four bits                                                                                                                                                                                                                                                                                                                                                                                  |

Before training it was right on a third of the requests. Laya and THX-01, the open models closest to Jev, are 843 MB and 644 MB as published and were left out for their size; how well they answer here was not measured.

## Changes to parameters

These were written by hand, for twelve models, and answered at four bits with the core's reader and the limits the app uses. Only the first five models were looked at while the training text was improved. The last three were written after it was finished and asked once.

| Models     | Requests | Right | Left to the assistant without need | Wrong |
| ---------- | -------- | ----- | ---------------------------------- | ----- |
| First five | 131      | 113   | 18                                 | 0     |
| Next four  | 91       | 81    | 9                                  | 1     |
| Last three | 54       | 47    | 7                                  | 0     |

A request that only the assistant can do counts as right when it is left to the assistant. Of the 145 that are only a change of values, 31 were left to it. The mistake is “make it taller” for a lamp, which grew its shade. All are in English and by one writer.

## Commands and questions about the model

Measured in the same way. The first four models were looked at while the training text was improved. The last two were written after it was finished and asked once.

| Models     | Requests | Right | Left to the assistant without need | Wrong |
| ---------- | -------- | ----- | ---------------------------------- | ----- |
| First four | 231      | 218   | 11                                 | 2     |
| Last two   | 70       | 64    | 5                                  | 1     |

The two mistakes among the first are “how much soil do I need”, answered with the plastic it takes, and “go back to the first version”, which undid one change. The last was “name this one Hallway shelf”, which kept the word “one”; the core has read that name rightly since.

## Meant for the app or not

Lines somebody could say during a conversation, written by hand and answered at four bits with the limit the app uses. The training text was improved by looking at the first set. The second was written after it. The training text and the limit were last settled with both results known.

| Set    | Meant for the app | Heard | For somebody else | Passed over |
| ------ | ----------------- | ----- | ----------------- | ----------- |
| First  | 61                | 60    | 38                | 15          |
| Second | 26                | 26    | 19                | 5           |

The one that is missed is “can people sit on that” about a bench; said again, it is heard. At 90 chances in 100 more talk is passed over, 27 and 9, and three requests are missed. Talk that is not passed over goes to the assistant, as all of it did before.

## Measure it

The `decide` tool runs the app's own code on a Mac, and CI runs it when the package changes:

```sh
cd Packages/Decider
xcodebuild build -scheme decide -destination 'platform=macOS' -configuration Release -derivedDataPath build
build/Build/Products/Release/decide --least 102 < training/requests.jsonl
build/Build/Products/Release/decide --least 280 < training/adjustments.jsonl   # its likeliest answers alone, 325 questions
build/Build/Products/Release/decide --least 320 < training/commands.jsonl      # the same, 350 questions
```

On the build machine half of the decisions took under 39 ms. The tool took 122 MB at its peak, MLX included. Getting ready the first time took 7 seconds, while the shaders were compiled, so a request waits at most 0.6 seconds and then counts as ordinary work.

Only a phone can say what it costs there. The log line of the category `router` has the likelihoods and the time of each decision.
