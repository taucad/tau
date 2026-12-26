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

`App/Agent/Router.swift` asks how much work a request is: quick, standard or demanding. `demand` and `pick_model` in `core/src/protocol.rs` turn that into a model, from the `routes` in `content/pack.json`.

`App/Agent/QuickChange.swift` goes first. It asks which parameter each part of a request means, or none, and then which way that parameter goes. `core/src/adjust.rs` writes both questions, reads the numbers and units from the words, and works the value out; `is_sure`, `fit` and `quick_step` in `core/src/protocol.rs` decide whether it may be used. When any part is unclear the assistant gets the whole request, and `Router` picks its model.

To use it from somewhere else, such as a voice or another agent, call `QuickChange.reading(of:in:)`. It changes nothing: it returns the values to set, or `nil`.

## The model

|                 |                                                                                                                                                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starts from     | [ettin-reranker-32m-v1](https://huggingface.co/cross-encoder/ettin-reranker-32m-v1) (Apache 2.0), on [ettin-encoder-32m](https://huggingface.co/jhu-clsp/ettin-encoder-32m) (MIT)                                    |
| Trained on      | 9,000 Rev0 requests put together from lists in `training/data.py`, and 6,000 questions from MASSIVE (CC BY 4.0), Banking77 (CC BY 4.0) and MultiNLI, so that it stays a general decider. No request of a real person |
| Size            | 32 million weights at four bits, 18.3 MB with its tokenizer                                                                                                                                                          |
| Rev0 requests   | 110 written by hand before the training text: 96% right in full precision and 94% at four bits. Of the 7 wrong, 2 got a weaker model than they needed                                                                |
| Other questions | 87% right on 300 public questions it did not see, in full precision                                                                                                                                                  |

Before training it was right on a third of the requests. Laya and THX-01, the open models closest to Jev, are 843 MB and 644 MB as published and were left out for their size; how well they answer here was not measured.

## Measure it

The `decide` tool runs the app's own code on a Mac, and CI runs it when the package changes:

```sh
cd Packages/Decider
xcodebuild build -scheme decide -destination 'platform=macOS' -configuration Release -derivedDataPath build
build/Build/Products/Release/decide --least 100 < training/requests.jsonl
```

On the build machine half of the decisions took under 39 ms, and the four-bit model was right on 102 of the 110 by its likeliest answer alone, before the rule. The tool took 122 MB at its peak, MLX included. Getting ready the first time took 7 seconds, while the shaders were compiled, so a request waits at most 0.6 seconds and then counts as ordinary work.

Only a phone can say what it costs there. The log line of the category `router` has the likelihoods and the time of each decision.
