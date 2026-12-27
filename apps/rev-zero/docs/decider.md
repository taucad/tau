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

`App/Agent/KernelChoice.swift` asks, while the kernel is on Auto and no model is open, whether a new model is best made from simple solids or as an exact shape. `making` in `core/src/protocol/kernel.rs` wants 85 chances in a hundred; otherwise the assistant chooses, as it does when the person names a kernel. `making_to_explain` says whose guide goes along with the request.

`App/Agent/ExampleOffer.swift` works beside the assistant and never delays it. When nothing is made yet, it asks whether one of the examples already is what the person wants. If so, a button in the working row opens a copy of it in place of the assistant's work. The examples' meanings are in `App/Model/Example.swift`; `may_offer` and `offer_stands` in `core/src/protocol/offer.rs` decide whether it is shown.

To use them from somewhere else, such as a voice or another agent, call `QuickChange.reading(of:in:)` or `QuickCommand.reading(of:in:within:)`. They change nothing: they return the values to set or the command, or `nil`.

## The model

|                     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starts from         | [ettin-reranker-32m-v1](https://huggingface.co/cross-encoder/ettin-reranker-32m-v1) (Apache 2.0), on [ettin-encoder-32m](https://huggingface.co/jhu-clsp/ettin-encoder-32m) (MIT)                                                                                                                                                                                                                                                                                                                                     |
| Trained on          | Text put together from lists: Rev0 requests (`training/data.py`), changes of parameters (`adjust.py`), commands and questions about the model (`commands.py`), requests for new models (`kernel_choice.py`), requests that an example answers (`examples.py`) and words heard in a spoken conversation (`meant.py`). Also questions from MASSIVE (CC BY 4.0), Banking77 (CC BY 4.0) and MultiNLI, so that it stays a general decider. No request of a real person. `training/README.md` has the runs and their shares |
| Size                | 32 million weights at four bits, 18.3 MB with its tokenizer                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Rev0 requests       | 110 written by hand before the training text: 103 right at four bits                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| The other questions | See below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Other questions     | 86% right on 300 public questions it did not see, in full precision                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Before training it was right on a third of the requests. Laya and THX-01, the open models closest to Jev, are 843 MB and 644 MB as published and were left out for their size; how well they answer here was not measured.

## Changes to parameters

These were written by hand, for twelve models, and answered at four bits with the core's reader and the limits the app uses. Only the first five models were looked at while the training text was improved. The others were looked at when the weights were chosen among averages, so new requests will do a little worse.

| Models     | Requests | Right | Left to the assistant without need | Wrong |
| ---------- | -------- | ----- | ---------------------------------- | ----- |
| First five | 131      | 111   | 20                                 | 0     |
| Last seven | 145      | 129   | 16                                 | 0     |

A request that only the assistant can do counts as right when it is left to the assistant. Of the 145 that are only a change of values, 35 were left to it. All are in English and by one writer.

## Commands and questions about the model

Measured in the same way, on 301 requests about six models: 285 right, 15 left to the assistant without need and 1 wrong. The mistake is “open the drawer”, which opened the project “Drawer knob”.

## An example that already is it

Measured in the same way, with all 28 examples to choose from. The training text was improved by looking at the first set. The second was written before the weights were final and asked once.

| Set    | Requests | Right | Not offered though it is one | Offered wrongly |
| ------ | -------- | ----- | ---------------------------- | --------------- |
| First  | 120      | 118   | 1                            | 1               |
| Second | 56       | 42    | 13                           | 1               |

The second row is what to expect of new requests. Not offering costs nothing: the assistant is at work already. The wrong offer in the second set is a grab handle for “a tap handle”.

## Which kernel makes a new model

Two sets were written by hand. The first was looked at while the training text was improved, the second was kept for measuring. The limit of 85 in a hundred was chosen from these scores, and so were the weights, among averages of saved states. Both sets are therefore a little kinder than new requests would be.

| Set    | Requests | Right by the likeliest answer | Decided by the rule | Decided wrongly |
| ------ | -------- | ----------------------------- | ------------------- | --------------- |
| First  | 90       | 83                            | 50                  | 2               |
| Second | 80       | 68                            | 37                  | 2               |

130 of the 170 ask for a new model. The phone decides two in three of these, and the assistant chooses for the rest as before. Three of the four mistakes make as an exact shape what was counted as simple solids: a box for a deck of cards, a lampshade of little triangles and a tiny house with a removable roof. The fourth is “could a machine shop work with your files?”, which asks for no model, so it only costs one guide. That exact shapes come out better for the requests counted as exact was not measured.

## Meant for the app or not

Lines somebody could say during a conversation, written by hand and answered at four bits with the limit the app uses. The training text was improved by looking at the first set. The second was written after it. The training text and the limit were last settled with both results known.

| Set    | Meant for the app | Heard | For somebody else | Passed over |
| ------ | ----------------- | ----- | ----------------- | ----------- |
| First  | 61                | 60    | 38                | 15          |
| Second | 26                | 26    | 19                | 5           |

The one that is missed is “add a back rest” for a bench; said again, it is heard. At 90 chances in 100 more talk is passed over, 27 and 9, and three requests are missed. Talk that is not passed over goes to the assistant, as all of it did before.

## Measure it

The `decide` tool runs the app's own code on a Mac, and CI runs it when the package changes:

```sh
cd Packages/Decider
xcodebuild build -scheme decide -destination 'platform=macOS' -configuration Release -derivedDataPath build
build/Build/Products/Release/decide --least 102 < training/requests.jsonl
build/Build/Products/Release/decide --least 280 < training/adjustments.jsonl   # its likeliest answers alone, 325 questions
build/Build/Products/Release/decide --least 320 < training/commands.jsonl      # the same, 350 questions
build/Build/Products/Release/decide --least 140 < training/kernel_choice.jsonl # the same, 170 questions
build/Build/Products/Release/decide --least 145 < training/examples.jsonl      # the same, 166 questions
build/Build/Products/Release/decide --least 118 < training/meant.jsonl         # the same, 144 questions
```

On the build machine half of the decisions took under 39 ms. The tool took 122 MB at its peak, MLX included. Getting ready the first time took 7 seconds, while the shaders were compiled, so a request waits at most 0.6 seconds and then counts as ordinary work.

Only a phone can say what it costs there. The log line of the category `router` has the likelihoods and the time of each decision.
