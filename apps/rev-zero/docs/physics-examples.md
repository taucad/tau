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

## Hinge, slide, turn and hold

Lengths and angles that a formula needs come from the file or from the shapes. Gravity is 9.81 m/s².

| #   | Example          | What is measured                                                               | Formula or source                                                                                                       | Band          |
| --- | ---------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------- |
| M1  | `drawer-box`     | How far a lid opens and a drawer comes out when they are pushed, both ways     | The limits the box is drawn for: 105° and 75 mm                                                                         | 1° and 0.2 mm |
| M2  | `ball-head`      | How far a camera on a ball head leans, toward three sides                      | Where a stem of radius r meets a rim of radius R at height h over the ball's centre: atan(R / h) - asin(r / √(R² + h²)) | 1°            |
| M3  | `soft-lid`       | How long a lid with a damper takes to close, and at which angles it stays open | The sum of damping / (torque of the weight - friction) over the angle; it stays where friction is the larger            | 10%           |
| M4  | `cup-lift`       | The torque of the shoulder's motor while the arm holds a cup                   | Each weight times how far out it is                                                                                     | 5%            |
| M5  | `gearbox`        | Turns and torque of the big wheel for one of the small                         | The teeth: 14 / 28 and 28 / 14                                                                                          | 1% and 5%     |
| M6  | `scissor-lift`   | The pull of the cable that holds the platform, at 15°, 25° and 40°             | Virtual work: the cable's force times its way is the weights times their rise                                           | 5%            |
| M7  | `screw-jack`     | Lift for each turn of the nut, and the torque that raises the load             | The step of the thread, 4 mm; the load times the step / 2π, and the friction in the thread                              | 1% and 5%     |
| M8  | `breakaway-clip` | The force at which a clip lets go                                              | The 25 N that its file states                                                                                           | 5%            |

**M4** also holds the cup's height to 5 mm and its lean to 2°, because the fingers hold it by friction alone.

**M5** is measured with a plain plate for the housing, because the housing is drawn with a kernel that this check does not build. It only holds the wheels.
