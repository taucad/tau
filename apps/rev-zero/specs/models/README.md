# What each agent asks, and what a project begins with

`Models.tla` specifies which model every agent asks when the person changes the app's defaults, a project, a thread or the setup in any order (D818 to D820). The rules themselves are pure functions in `core/src/protocol`: `setting_from` in `choice.rs`, and `model_in_force`, `start_pick`, `keeps_own_model`, `starts_with_own_model` and `switch_step` in `switching.rs`. Kani proves them for every record in `core/proofs/src`. This specification runs them one after the other and compares what is asked with what the person was last told.

What happens when instructions arrive late or in another order is in `specs/threads`.

## Run it

```sh
scripts/specs.sh quick   # with all the other small models
scripts/specs.sh fast    # every model in seconds, with tlx
```

## What holds

| Property           | In plain words                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CoordinatorKeeps` | A coordinator asks the default of the moment its project was made, and since then only what the person said for it or for the whole project      |
| `AgentKeeps`       | A thread, or a worker of the coordinator's, asks what it started with, or the person's word for it since. After "only this" it has its own again |
| `SettingsKeep`     | A project has the setup and the design that it was made with, or that were chosen in it since. Effort and variants are read by the same rule     |
| `OnlyHolds`        | "Use only this" holds for everybody but those that the person gave another model afterwards                                                      |
| `NothingLeaves`    | While the coordinator asks a model on this device, nobody in the project asks another                                                            |
| `DefaultKeeps`     | The app's default is what the person chose as such. Nothing in a project changes it                                                              |

All are invariants: they hold in every state that can be reached.

Bounds: two models of Tau's and one on the device, two designs and all four setups. `target` has one project with two agents and nine steps, `target-projects` two projects with one agent each and seven steps.

## Mistakes it catches

Each of these runs the same model with one switch turned to a mistake. Each must fail, and with the property named.

| Configuration               | The mistake                                                                   | It breaks          |
| --------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| `before-project-follows`    | A project without a choice reads the app's default, as it was before          | `CoordinatorKeeps` |
| `before-settings-follow`    | The same for the setup and the design                                         | `SettingsKeep`     |
| `before-agent-follows`      | A thread without a choice reads the project, as it was before                 | `AgentKeeps`       |
| `mistake-lost-pick`         | A pick for a deleted project changes the app's default, as it was before      | `DefaultKeeps`     |
| `mistake-lifted-to-project` | Lifting "only this" gives a thread the coordinator's model instead of its own | `AgentKeeps`       |
