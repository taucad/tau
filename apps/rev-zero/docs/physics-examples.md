# Examples that show a kind of physics

Each kind of physics has a model in `content/examples` that shows it. The same file is what somebody opens in the app and what is measured here: the check reads its USD, hands it to MuJoCo and holds what happens against a formula or a published value.

```sh
scripts/build-physics.sh linux
cd core && cargo run --release --features physics --example physics        # all of them
cd core && cargo run --release --features physics --example physics -- C4  # one, by its number or its folder
```

It fails when a value is outside its band, when an example measures nothing, and when the reader has something to say about an example's physics. `.github/workflows/rev-zero-examples.yml` runs it for each pull request that changes an example, the reader, the materials or the solver.

A band is written here before the example is built. It may become narrower. It becomes wider only with a reason on this page.

Every run without a bending sheet or solid is also held against its energy: what came in is what is held, what was lost and what bent something for good. What nobody can explain may be 1% of the most that went one way, and what lifts everything that moves by 0.01 mm. The worst run of an example is told, and one outside fails it ([D658](decisions/physics-words.md)).

**M1**, **D4** and **T3** are also pulled by a finger, on a drawer, a cloth and the handle of a rope. It pulls with its most, to 1%, and never moves what stands on the ground ([D663](decisions/physics-words.md)).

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
| C9  | `shaker`         | How far the file moves the trays                                | 40 mm from end to end                                                                                                               | 1%     |
|     |                  | How far a block slides on the slow tray, 1.5 times a second     | 0, because 1.78 m/s² is less than µ g = 2.94 m/s²                                                                                   | 1 mm   |
|     |                  | How far a block slides on the fast tray, 3 times a second       | 30.4 mm, worked out in small steps for a thing that friction holds up to its most and slows by its most                             | 5%     |
| C10 | `puck-table`     | How far a puck glides that is flicked slantwise at 1 m/s        | v² / (2 µ g), 255 mm                                                                                                                | 5%     |
|     |                  | The angle between its way and the push                          | 0                                                                                                                                   | 1°     |
| C11 | `six-forms`      | The weight of a block, an egg, a bar, a pill and a wedge of oak | Volume by formula times density                                                                                                     | 1%     |
|     |                  | How far each moves in 5 s on the floor                          | 0                                                                                                                                   | 0.5 mm |

How the less obvious ones are measured, and what was found:

- **C2** starts each slope from the thing at rest. Dropped onto a slope, it tips over sooner.
- **C3** has a band of 2 mm because friction in the solver gives way very slowly under a load that stays. With steps of a quarter of a millisecond the arch settles by about 1 mm in 10 s, with the usual ones by almost 3.
- **C4** counts a block as sliding at 5 mm/s over the board, for the same reason. Rubber creeps by a fraction of a millimetre long before it slides.
- **C4** is measured three times: as it is, with the parts of the file in the other order, and with all of it turned by 30° about each axis.
- **C5** needs two values that are in no table, how much felt resists rolling and wood resists spinning. The example states them as estimates, so what is checked is that they do what the formula says.
- **C6** takes the mean of 16 drops from heights that differ by less than 10 mm. One bounce depends on where within a step the ball lands, and can be more than 10% off.
- **C7** needs steps of 1/20 of a millisecond: at 12 m/s the ball goes 0.6 mm in each. The glass does not break, as Rev0 has no cracks.
- **C8** is measured as the maker does it, without the note: pulled off under a sheet of steel, and pushed along on top of one. The friction of the magnet is not from a table but from the two forces of its page. **A limit:** a foot of the magnet that is a hair out of touch still pulls, but has no friction. When a load tilts the magnet, it slides at about 60% of the force.
- **C9** lets a block that rides along wander by up to 1 mm: it trembles on its tray by hundredths of a millimetre, and each time it comes down a little beside where it was.

## Hinge, slide, turn and hold

Lengths and angles that a formula needs come from the file or from the shapes. Gravity is 9.81 m/s².

| #   | Example           | What is measured                                                                                                        | Formula or source                                                                                                       | Band                      |
| --- | ----------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| M1  | `drawer-box`      | How far a lid opens and a drawer comes out when they are pushed, both ways                                              | The limits the box is drawn for: 105° and 75 mm                                                                         | 1° and 0.2 mm             |
| M2  | `ball-head`       | How far a camera on a ball head leans, toward three sides                                                               | Where a stem of radius r meets a rim of radius R at height h over the ball's centre: atan(R / h) - asin(r / √(R² + h²)) | 1°                        |
| M3  | `soft-lid`        | How long a lid with a damper takes to close, and at which angles it stays open                                          | The sum of damping / (torque of the weight - friction) over the angle; it stays where friction is the larger            | 10%                       |
| M4  | `cup-lift`        | The torque of the shoulder's motor while the arm holds a cup                                                            | Each weight times how far out it is                                                                                     | 5%                        |
| M5  | `gearbox`         | Turns and torque of the big wheel for one of the small                                                                  | The teeth: 14 / 28 and 28 / 14                                                                                          | 1% and 5%                 |
| M6  | `scissor-lift`    | The pull of the cable that holds the platform, at 15°, 25° and 40°                                                      | Virtual work: the cable's force times its way is the weights times their rise                                           | 5%                        |
| M7  | `screw-jack`      | Lift for each turn of the nut, and the torque that raises the load                                                      | The step of the thread, 4 mm; the load times the step / 2π, and the friction in the thread                              | 1% and 5%                 |
| M8  | `breakaway-clip`  | The force at which a clip lets go                                                                                       | The 25 N that its file states                                                                                           | 5%                        |
| M9  | `joystick`        | How far a stick on one joint with six ways leans by its own weight, and how far it can go to a side and into a corner   | Weight times lever times cos θ is stiffness times θ; its limits, 25° each way, and acos(cos² 25°) = 34.8°               | 2% and 1°                 |
| M10 | `turntables`      | The speed of a motor that is told a speed, against friction                                                             | The speed it is told less friction / damping: 3.29 rad/s                                                                | 2%                        |
|     |                   | Where one stops that has a spring too                                                                                   | damping times speed / stiffness: 40°                                                                                    | What friction holds: 2.4° |
| M11 | `joint-row`       | How far four bars swing when down is suddenly slantwise: one on a pin, one that slides, one on a ball, one that is held | Twice the angle they would rest at; the end of the slide, 18 mm; and 0                                                  | 3%, 0.1 mm, 0.1°          |
| M12 | `closed-loops`    | The gap where a loop of four bars closes, by a ball, a pin and a weld                                                   | 0                                                                                                                       | 0.1 mm                    |
| M13 | `hand-crank-lamp` | The speed at which a hand turns a generator with a lamp on it                                                           | What it pulls over K² / R: 6.28 rad/s                                                                                   | 2%                        |
|     |                   | What the hand puts in, against what the lamp makes in the study of its board                                            | Each other: 0.987 W                                                                                                     | 2%                        |
|     |                   | The speed when it is fed with 1 V instead                                                                               | 1 V / K: 2 rad/s                                                                                                        | 2%                        |
|     |                   | The swing of the rocker while the crank goes round                                                                      | The law of cosines, with crank and coupler in one line: 63.1°                                                           | 0.5°                      |
|     |                   | How far 1 N m moves the crank of the welded one                                                                         | 0                                                                                                                       | 0.1°                      |

**M4** also holds the cup's height to 5 mm and its lean to 2°, because the fingers hold it by friction alone.

**M5** is measured with a plain plate for the housing, because the housing is drawn with a kernel that this check does not build. It only holds the wheels.

## Bend, clip, squeeze, hang, dent, crumple and stay bent

CalculiX is another solver, with finer pieces and elements of a higher order. What it was given is beside the [charter](https://github.com/taucad/tau-brain/tree/main/research/artifacts/rev0-physics-and-materials-charter/bend-clip-crush).

| #   | Example          | What is measured                                                               | Formula or source                                                                                     | Band |
| --- | ---------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ---- |
| D1  | `sagging-shelf`  | How far the front edge sags                                                    | P a² (3 L − a) / 6 E I + w L⁴ / 8 E I, times 0.968 for a board held at its whole width, by CalculiX   | 5%   |
| D2  | `phone-case`     | The force that slides the phone into its case, and out of it                   | 2 · 14.9 N · µ: what pushes one clip out by its reach, by CalculiX                                    | 25%  |
|     |                  | Whether it stays on upside down, and shaken at 5 g                             | It does                                                                                               |      |
| D3  | `pressed-sponge` | How far 1 kg squeezes it                                                       | F h / (E A), times 0.856 for faces that stick, by CalculiX                                            | 5%   |
| D4  | `table-cloth`    | How far the middle of a side hangs down                                        | A strip that bends under its own weight: B θ″ = −w (L − s) cos θ                                      | 5%   |
|     |                  | Points of the cloth in the table top                                           | 0                                                                                                     | 0    |
| D5  | `cable-clip`     | The smallest radius of the cable, at the clip                                  | The same equation, with the cable's own B and w                                                       | 10%  |
|     |                  | How far its end hangs down                                                     | The same                                                                                              | 5%   |
| D6  | `thumb-in-clay`  | The depth of the dent that stays                                               | 3.3 mm, by CalculiX                                                                                   | 15%  |
| D7  | `crushed-can`    | Whether it stays crushed                                                       | It keeps less than 65% of its height                                                                  |      |
|     |                  | The area of its metal                                                          | As before                                                                                             | 1.5% |
| D8  | `bent-metal`     | The angle a strip and a wire keep after they were folded                       | The bend they were given, less what springs back: the moment of the section while it yields, over E I | 10%  |
| D9  | `two-ways`       | How far the front edge of a shelf of acrylic sags                              | As in D1                                                                                              | 5%   |
|     |                  | How far it bends in MuJoCo, and in a study of the same file on a grid of cubes | The other one                                                                                         | 5%   |

How the less obvious ones are measured, and what was found:

- **D2** is held by the two ends of its back, as by two fingers. The force depends on that: with the whole back held it is 5 to 6 times as much. A straight guide moves the phone, and the force is the mean while the clips lean on its straight sides. **Still owed:** a comparison with a real case, which the charter asks for.
- **D3** had a band of 15% for the plain formula, which is for a block that slides on what presses it.
- **D5** is measured 8 s after it was let go from level, when it has come to rest. How much its strands slow it is an estimate in the file.
- **D6** is right for a deep dent. A light push of 15 N leaves about a third too little, because the pieces of the clay are then wider than the dent.
- **D7** takes about 3 minutes, more than all the others. Only its shape is checked: the force of the press has not settled, and must not be shown.
- **D8** works out the bend that was given from the shape under load, at each joint of the strip and the wire.
- **D9** is of acrylic, because a study counts the grain of wood and MuJoCo does not: the oak shelf of D1 bends by a tenth more in a study.

## Springs, cables and pulleys

| #   | Example                | What is measured                                                                          | Formula or source                                                               | Band |
| --- | ---------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---- |
| T1  | `kitchen-scale`        | Way of the pan under 1 kg, and what the needle shows                                      | Weight over stiffness                                                           | 2%   |
| T1b | `clothes-peg`          | How far it opens for a torque                                                             | Torque over stiffness, less the 20° by which its spring is wound up             | 2%   |
| T2  | `overstretched-spring` | What stays after it was pulled by 30, 60 and 100 mm                                       | How far it was pulled, less the 40 mm that it can take                          | 5%   |
| T3  | `block-and-tackle`     | The pull that lifts the load, and the way of the hand over that of the load               | A quarter of the load, and 4                                                    | 5%   |
| T4  | `rope-on-a-bollard`    | The pull at which one turn of rope slips, over the hold                                   | e^(µθ), at a friction of 0.3                                                    | 5%   |
| T5  | `catapult`             | The greatest speed of the ball                                                            | Energy that the cord loses, less what lifts the arm and the ball                | 10%  |
| T5b | `stiff-cable`          | The pull at which a cable that rubs in its sleeve raises 1 kg, and at which it comes down | The weight and 2 N more, and 2 N less                                           | 5%   |
| T9  | `hanging-basket`       | The greatest pull of the cord when the basket has fallen until it is tight                | m g (1 + √(1 + 2 k h / (m g))): h how far it falls, k the stiffness of the cord | 10%  |
|     |                        | The load of the study of the hook                                                         | That greatest pull                                                              | 5%   |
|     |                        | How many times over the hook takes it                                                     | A round bar that is bent, without the corner where it meets its plate           | 15%  |
| T10 | `diving-board`         | How far the study says that the board bends under the block                               | F L³ / (3 E I)                                                                  | 5%   |
|     |                        | The stiffness of the spring that it swings on                                             | The load over that bend, times L²                                               | 5%   |
|     |                        | How often it swings in a second                                                           | √(k / (M + 33/140 m)) / 2π: M the block, m the free part of the board           | 5%   |

**T2** may be off by half a millimetre where nothing should stay. **T4** counts the rope as slipping once the hand has given way by 2 mm. Before that it creeps by about one, as in C4. **T9** and **T10** are a trial and a study of the same file that use each other's number: the greatest pull of the cord is the load of the hook's study, and the bend of the board is the stiffness of its spring. The number is written in the file, and the check says when the two no longer agree.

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
