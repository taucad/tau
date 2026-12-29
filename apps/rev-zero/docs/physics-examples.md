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

Friction, bounce and density are those of the [materials table](decisions/materials.md). The friction of two things is the geometric mean of their own, and gravity is 9.81 m/s².

| #   | Example          | What is measured                                                | Formula or source                                                                                                                   | Band   |
| --- | ---------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------ |
| C1  | `roly-poly`      | Its weight                                                      | The volumes of its balls and of the slice of brass, by formula, times the densities of the table                                    | 1%     |
|     |                  | Its lean 20 s after it was pushed over by 60°                   | 0, because its centre of mass is under the middle of the ball it stands on                                                          | 2°     |
| C2  | `phone-stand`    | How far phone and stand move in 10 s                            | 0                                                                                                                                   | 0.5 mm |
|     |                  | The slope of the table at which they tip over backwards         | atan(d / h): d from their centre of mass to the back edge of the foot, h its height                                                 | 1°     |
| C3  | `stone-arch`     | How far any stone moves in 10 s                                 | 0                                                                                                                                   | 2 mm   |
|     |                  | Whether it comes down without its keystone                      | It does                                                                                                                             |        |
| C4  | `ramp`           | The slope at which nylon, oak and rubber slide on oak           | atan(µ)                                                                                                                             | 1°     |
| C5  | `ball-run`       | How far a ball rolls on felt from the speed v at its start      | 7 v² r / (10 b g): r its radius, b its rolling friction                                                                             | 10%    |
|     |                  | Its speed in the end                                            | 0                                                                                                                                   | 1 mm/s |
|     |                  | How fast a turning table takes a ball along that lies on it     | s g / (0.4 r²): s its friction of spinning on the spot                                                                              | 10%    |
|     |                  | How fast that ball turns in the end                             | As fast as the table, 2 turns a second                                                                                              | 2%     |
| C6  | `bouncing-balls` | How high rubber, oak and steel come back from 250 mm, and again | e² of the height before: e is the share of the speed that is kept                                                                   | 10%    |
| C7  | `ball-and-glass` | How fast the steel ball is                                      | More than 10 m/s                                                                                                                    |        |
|     |                  | How far its middle gets                                         | The front of the glass less the radius of the ball                                                                                  | 3 mm   |
|     |                  | Whether it goes through 3 mm of glass                           | It does not                                                                                                                         |        |
| C8  | `note-magnet`    | How far magnet and note move in 10 s                            | 0                                                                                                                                   | 0.5 mm |
|     |                  | The force that pulls the magnet straight off                    | 58.8 N, about 6 kg, from the [maker's page](https://www.supermagnete.de/eng/magnetic-hooks/hook-magnet-black-16.3mm-16.3mm_FTNB-16) | 10%    |
|     |                  | The force that pushes it along the steel                        | 11.8 N, about 1.2 kg, from the same page                                                                                            | 10%    |

How the less obvious ones are measured, and what was found:

- **C2** is listed as failing for now. The reader takes the stand for its hull, which is full where the phone goes. With hollow parts read as they are, it tips over at 16.0°, where 16.7° is expected. The measurement starts each slope from the thing at rest. Dropped onto a slope, it tips over sooner.
- **C3** has a band of 2 mm because friction in the solver gives way very slowly under a load that stays. With steps of a quarter of a millisecond the arch settles by about 1 mm in 10 s, with the usual ones by almost 3.
- **C4** counts a block as sliding at 5 mm/s over the board, for the same reason. Rubber creeps by a fraction of a millimetre long before it slides.
- **C5** needs two values that are in no table, how much felt resists rolling and wood resists spinning. The example states them as estimates, so what is checked is that they do what the formula says.
- **C6** takes the mean of 16 drops from heights that differ by less than 10 mm. One bounce depends on where within a step the ball lands, and can be more than 10% off.
- **C7** needs steps of 1/20 of a millisecond: at 12 m/s the ball goes 0.6 mm in each. The glass does not break, as Rev0 has no cracks.
- **C8** is measured as the maker does it, without the note: pulled off under a sheet of steel, and pushed along on top of one. The friction of the magnet is not from a table but from the two forces of its page. **A limit:** a foot of the magnet that is a hair out of touch still pulls, but has no friction. When a load tilts the magnet, it slides at about 60% of the force.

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

## Tendons and muscles

The sources are named in [the decisions](decisions/tendons.md). The bones do not touch each other in T6.

| #   | Example | What is measured                                                        | Formula or source                                                          | Band |
| --- | ------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---- |
| T6  | `hand`  | How far each tendon runs when one joint turns, 91 times                 | Its published lever arm times the angle                                    | 10%  |
|     |         | Which joints each of the 36 tendons moves when it is pulled alone       | Anatomy: each by at least 1° its way, and no joint of another finger by 1° |      |
| T7  | `elbow` | The greatest force of each of the 7 muscles, over angles from 0 to 140° | Holzbaur and others 2005, table 1                                          | 10%  |
|     |         | The length of its fibres where it has that force                        | The same                                                                   | 10%  |
|     |         | Its mean lever arm                                                      | The same                                                                   | 10%  |
|     |         | Which way a loose arm goes when one muscle pulls                        | Up for those that bend it, down for the triceps                            |      |

- **T6** holds the other joints with springs and takes away gravity, so that nothing sags. A finger that is pulled aside takes its neighbour with it when bones touch, which says nothing about the tendon.
- **T7** holds the arm at 15 angles, 10° apart. What a muscle pulls with only because it is stretched does not count.
- **A limit:** the lever arms that no open source gives are chosen, and not measured here. They are most of the thumb's.
