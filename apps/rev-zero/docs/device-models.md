# Language models on the device

The assistant can be answered by a model that runs on the phone or iPad: Apple's built-in one, or one downloaded from Tau. The decisions are D90 to D95 in [the charter](charter.md).

They are hidden until the person turns on "Models on this device" in Feature flags (D1130).

## Who answers

`App/Agent/Providers.swift` picks a provider by the model's id. Each takes the request the app already makes and returns the `Reply` the loop already reads.

| Id                  | Provider             | Runs on                                                      |
| ------------------- | -------------------- | ------------------------------------------------------------ |
| `device-apple`      | `AppleProvider`      | Apple's Foundation Models. Private Cloud Compute is not used |
| any other `device-` | `DownloadedProvider` | MLX, through `LanguageHost` and `Packages/DeviceModels`      |
| everything else     | `HostedProvider`     | Tau's gateway                                                |

To add another kind, write a provider and put it in `Providers`. An id that begins with `device-` never reaches the gateway.

## How a small model is asked

- **It lists features.** The reply is one JSON object: a tool and its input. `core/src/features.rs` checks the list, names each fault in words the model can act on, and writes the OpenSCAD.
- **The output is held to a schema,** by XGrammar for downloaded models and by Apple's guided generation for Apple's. `StepSchema.swift` makes one schema from the tools on offer.
- **A profile in `content/pack.json` says how to ask:** instructions, examples, tools, the length of a reply and what of the screen is shown. The longest `for` that begins the id counts. A model without a profile is not offered.
- **The person's own instructions always go along (D161).** What they gave a project goes along as words when there is room, and its pictures never.
- **What is said to a model here is marked and never sent to Tau (D96),** also when the person picks one of Tau's models later. The model on the screen is.
- **When Tau cannot answer under Auto (D97),** offline, signed out, without credit or without permission, the app offers a model here for that one request. It does not switch by itself.
- **What does not fit is left out** in the order `context_plan` decides: earlier requests first, then the model's list, down to its values.

## Add a model without a new build

1. Add it to `apps/libs/api-llm-gateway/src/models/device-models.json` on `main`, with `listed: false`, and its sources to the file beside it. It has to be an architecture the pinned `mlx-swift-lm` knows, with a byte-level BPE tokenizer, under a licence that allows passing it on.
2. Make its `tokens.check.json` with `Packages/DeviceModels/tokens/check.py`. The app refuses a model whose tokenizer gives other answers.
3. Run the workflow `dependency-files-publish.yml` on `main` with the model's id. It copies the files to both dependency hosts, each named by its hash.
4. Set `listed: true`. The app reads the list from `GET /v1/device-models`, at most once an hour.

Raise `revision` whenever a file changes. To withdraw a model, set `listed: false`: whoever has it keeps it. To stop it everywhere, take its profile out of the pack.

## Measured

On the build machine, a virtual Mac with 7 GB, with the app's own runtime and greedy replies on 26 December 2026:

| Qwen 3.5 2B, four bits    |                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------- |
| Loading                   | 7.5 s                                                                            |
| Reading and writing       | about 430 and 29 to 37 tokens a second                                           |
| A whole model             | 8 s. The first one after loading takes 15 s more, while the shaders are compiled |
| Memory                    | 1.0 GB at rest, 1.8 GB at most, 10 MB after                                      |
| Builds at the first reply | 18 of 20 requests                                                                |
| Right at the first reply  | 5 of 20 requests                                                                 |

The 20 requests are `bench/requests.json`. They ask for whole models, once, without the round in which the app reports faults and the model corrects them. "Right" means that it builds, with the bodies, the outside size and the volume such a part has, so a cup that is not hollow is wrong. The first instructions gave 15 and 2.

With the same weights in llama.cpp on a processor, Qwen 3.5 2B also got 5 right and Qwen 3.5 4B got 8. Writing OpenSCAD of its own, 4B got none of 8. These are single runs: an order, not percentages. So these are models for simple shapes and changed sizes, as the app says.

Not measured: Apple's model, Qwen 3.5 4B with the app's own runtime, and anything on an iPhone or iPad.

## Measure it

```sh
cd Packages/DeviceModels
xcodebuild build -scheme tell -destination 'platform=macOS' -configuration Release -derivedDataPath build CODE_SIGNING_ALLOWED=NO
./fetch.sh qwen3.5-2b /tmp/qwen
build/Build/Products/Release/tell bench /tmp/qwen --requests bench/requests.json --profile bench/features.json --out results.json
```

`rev-zero-models.yml` does the same when the package changes, and by hand for either model. `cargo run --release --example features` in `core` builds the lists that come back and gives their size and bodies.

## Known limits

- XGrammar 0.1.30, the version inside `mlx-swift-lm`, lets a bound such as 0.1 also be written `0,1`, and does not let a number between -1 and 0 be written. The schema therefore has whole bounds only, and a place such as -0.5 cannot be asked for by a downloaded model.
- A spoken conversation (D55) runs on Tau’s servers, so the app does not offer one while a model on the device is chosen, and ends one when such a model is picked. Dictation stays on the device and works.
- A model and the quick decider are never in memory together, so while one is loaded every request counts as ordinary work, and a changed size is not read by the quick decider (D165) but goes to the model.
