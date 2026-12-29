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

## Bend, clip, squeeze, hang, dent, crumple and stay bent

CalculiX is another solver, with finer pieces and elements of a higher order. What it was given is beside the [charter](https://github.com/taucad/tau-brain/tree/main/research/artifacts/rev0-physics-and-materials-charter/bend-clip-crush).

| # | Example | What is measured | Formula or source | Band |
| --- | --- | --- | --- | --- |
| D1 | `sagging-shelf` | How far the front edge sags | P a² (3 L − a) / 6 E I + w L⁴ / 8 E I, times 0.968 for a board held at its whole width, by CalculiX | 5% |
| D2 | `phone-case` | The force that slides the phone into its case, and out of it | 2 · 14.9 N · µ: what pushes one clip out by its reach, by CalculiX | 25% |
| | | Whether it stays on upside down, and shaken at 5 g | It does | |
| D3 | `pressed-sponge` | How far 1 kg squeezes it | F h / (E A), times 0.856 for faces that stick, by CalculiX | 5% |
| D4 | `table-cloth` | How far the middle of a side hangs down | A strip that bends under its own weight: B θ″ = −w (L − s) cos θ | 5% |
| | | Points of the cloth in the table top | 0 | 0 |
| D5 | `cable-clip` | The smallest radius of the cable, at the clip | The same equation, with the cable's own B and w | 10% |
| | | How far its end hangs down | The same | 5% |
| D6 | `thumb-in-clay` | The depth of the dent that stays. **It fails** | 3.3 mm, by CalculiX | 15% |
| D7 | `crushed-can` | Whether it stays crushed | It keeps less than 65% of its height | |
| | | The area of its metal | As before | 1.5% |
| D8 | `bent-metal` | The angle a strip and a wire keep after they were folded | The bend they were given, less what springs back: the moment of the section while it yields, over E I | 10% |

How the less obvious ones are measured, and what was found:

- **D2** is held by the two ends of its back, as by two fingers. The force depends on that: with the whole back held it is 5 to 6 times as much. A straight guide moves the phone, and the force is the mean while the clips lean on its straight sides. **Still owed:** a comparison with a real case, which the charter asks for.
- **D3** had a band of 15% for the plain formula, which is for a block that slides on what presses it.
- **D5** is measured 8 s after it was let go from level, when it has come to rest. How much its strands slow it is an estimate in the file.
- **D6** keeps about half of the dent it should. The finer the clay is divided, the closer it comes, and it is not close at any size that runs fast enough to watch.
- **D7** takes 6 to 8 minutes, more than all the others. Only its shape is checked: the force of the press has not settled, and must not be shown.
- **D8** works out the bend that was given from the shape under load, at each joint of the strip and the wire.

## Springs, cables and pulleys

| #   | Example                | What is measured                                                            | Formula or source                                                   | Band |
| --- | ---------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---- |
| T1  | `kitchen-scale`        | Way of the pan under 1 kg, and what the needle shows                        | Weight over stiffness                                               | 2%   |
| T1b | `clothes-peg`          | How far it opens for a torque                                               | Torque over stiffness, less the 20° by which its spring is wound up | 2%   |
| T2  | `overstretched-spring` | What stays after it was pulled by 30, 60 and 100 mm                         | How far it was pulled, less the 40 mm that it can take              | 5%   |
| T3  | `block-and-tackle`     | The pull that lifts the load, and the way of the hand over that of the load | A quarter of the load, and 4                                        | 5%   |
| T4  | `rope-on-a-bollard`    | The pull at which one turn of rope slips, over the hold                     | e^(µθ), at a friction of 0.3                                        | 5%   |
| T5  | `catapult`             | The greatest speed of the ball                                              | Energy that the cord loses, less what lifts the arm and the ball    | 10%  |

**T2** may be off by half a millimetre where nothing should stay. **T4** counts the rope as slipping once the hand has given way by 2 mm. Before that it creeps by about one, as in C4.
