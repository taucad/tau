# Language models on the device

> Unfinished. Nothing here is merged, and both models are still `"listed": false`.

The person can pick a model that runs on their own iPhone or iPad: Apple's built-in one, or one Tau offers as a download. The decisions are D90 to D95 in [the charter](charter.md).

## How it fits together

| Part                                      | Where                                                                                                                                           |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| One way to ask any model                  | `AssistantProvider` in `App/Agent/Providers.swift`. Three answer to it: `HostedProvider` (Tau's gateway), `AppleProvider`, `DownloadedProvider` |
| What a small model is asked               | `profiles` in `content/pack.json`, cut to the model's window in `App/Agent/PlannedRequest.swift`                                                |
| What it may answer                        | One JSON object, a tool call or its closing words. `App/Agent/StepSchema.swift`                                                                 |
| From a list of solids and cuts to a model | `core/src/features.rs`. Examples in `content/features`                                                                                          |
| The list, the downloads and the files     | `App/Agent/DeviceModels.swift`, `App/Agent/ModelDownloads.swift`                                                                                |
| Who may use the memory                    | `App/Agent/LanguageHost.swift`                                                                                                                  |
| Running a downloaded model on MLX         | `Packages/DeviceModels`                                                                                                                         |

What may happen next in a download, in memory, in the window and in where a request goes is decided by proved rules in `core/src/protocol.rs`.

## Adding a model

A model that MLX can run, with a byte-level BPE tokenizer like Qwen's, needs no new build:

1. In `taucad/tau` on `main`, add it to `device-models.json` and `device-models.sources.json` in `apps/libs/api-llm-gateway/src/models`, with `"listed": false`.
2. Dispatch `dependency-files-publish.yml` with its id. It copies the files to Tau's bucket and reads them back.
3. Set `"listed": true`. A check fails if either host lacks a file.
4. Add a profile to `content/pack.json` if `device-` does not suit it.

A new tokenizer or a new way of running models needs code here, and an entry with `needs.build` set to the first build that has it.

## Which models, and how good they are

Twenty requests for simple parts (`Packages/DeviceModels/bench/requests.json`), one try each, without the corrections the app asks for. “Right” means that it builds, has the number of bodies and the size asked for, and has the volume such a part has. Measured on 2026-12-26 with the same weights at four bits in llama.cpp.

| Model                                         | Download | It writes                 | Builds                | Right   |
| --------------------------------------------- | -------- | ------------------------- | --------------------- | ------- |
| Qwen3.5 2B                                    | 1.7 GB   | A list of solids and cuts | 17 of 20              | 5 of 20 |
| Qwen3.5 4B                                    | 3.0 GB   | A list of solids and cuts | 18 of 20              | 8 of 20 |
| Qwen3.5 4B                                    | 3.0 GB   | OpenSCAD of its own       | 5 of 8, stopped early | 0 of 8  |
| OpenSCAD-Code-Qwen3.5-Preview 9B, not offered | 5.0 GB   | OpenSCAD of its own       | 19 of 20              | 9 of 20 |

These are small numbers from one run: read them as an order, not as percentages.

On a Mac in CI (7 GB, Apple graphics through a virtual machine) the 2B model on MLX loads in 7 seconds, reads about 430 tokens a second and writes 36. A request took 6 seconds. That run used the earlier instructions, and 2 of its 20 answers were right. It needs 1.0 GB at rest and 1.6 GB at most, and leaves nothing behind after five loads. `.github/workflows/rev-zero-models.yml` repeats this on every change to the package.

Left out: the Dust models (2B, 4B and 9B), whose licence forbids commercial use, and Gemma 4, whose tokenizer is of another kind.

**Not known yet:** speed, memory and heat on a real iPad or iPhone, and how well Apple's model does. Neither the simulator nor CI can run Apple's.
