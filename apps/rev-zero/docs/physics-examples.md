# Examples that show a kind of physics

Each kind of physics has a model in `content/examples` that shows it. The same file is what somebody opens in the app and what is measured here: the check reads its USD, hands it to MuJoCo and holds what happens against a formula or a published value.

```sh
scripts/build-physics.sh linux
cd core && cargo run --release --features physics --example physics        # all of them
cd core && cargo run --release --features physics --example physics -- C4  # one, by its number or its folder
```

It fails when a value is outside its band, when an example measures nothing, and when the reader has something to say about an example's physics. `.github/workflows/rev-zero-examples.yml` runs it for each pull request that changes an example, the reader, the materials or the solver.

A band is written here before the example is built. It may become narrower. It becomes wider only with a reason on this page.

## Adding one

A kind of physics has a file in `core/examples/physics/`. An example is a row in its `EXAMPLES` and a function that runs the model and says what it measured. `run.rs` has what such a function needs: the place, speed and lean of a body, the angle of a joint, the force in a tie, and a hand that pulls. Add the file to `EVERY` in `main.rs`, and the example to the table here with its formula or source and its band.

An example that is known to be outside its band stays in the list, with the reason in `fails`. The check then tells it each time and counts it as failed, but goes on. Once it is inside, the check fails until the reason is taken away, so that it cannot hide a later failure. An example that breaks, or measures nothing, fails whatever the list says. These rules are proved (`core/proofs/src/verdict_proofs.rs`).

## Rest, slide, roll, bounce and stick

The friction of two things is the geometric mean of their own, and gravity is 9.81 m/s².

| #   | Example | What is measured                                      | Formula or source | Band |
| --- | ------- | ----------------------------------------------------- | ----------------- | ---- |
| C4  | `ramp`  | The slope at which nylon, oak and rubber slide on oak | atan(µ)           | 1°   |

**C4** counts a block as sliding at 5 mm/s over the board. Friction in the solver gives way very slowly under a load that stays, so rubber creeps by a fraction of a millimetre long before it slides.
