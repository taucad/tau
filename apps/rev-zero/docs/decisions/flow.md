# Decisions: flow

How air and water go round a part, what pushes on it, and how warm air rises. Part of [analyses](analyses.md); the code is `core/analysis/src/flow/`.

## D391: Air is nineteen numbers in a cube, and only three things of them are kept

Lattice Boltzmann on the grid of cubes that every analysis uses: a cube holds one number for each way out, a step moves each to the next cube and lets what arrives collide. It needs no equation over the whole box, so it suits a graphics processor.

The trial let two kinds of these numbers settle at two speeds. In thin air on a coarse grid that ran away: a ball eight cubes across ended in no number at all. Now only mass, momentum and stress are kept of what arrives, and what leaves is made from those ("recursive regularised", Malaspinas 2015). The trial's cases came out as exact as before or better, and nothing here has run away since, up to a Reynolds number of 100,000.

**Where the surface cuts a cube is read from how full the cube and its neighbours are.** So flow needs no more of a shape than strength does. A ball ten cubes across came out 10% too high with it and 18% without.

## D392: Pressure waves leave through the open sides

A box with ends that hold the speed and the pressure throws every wave back, and the trial's ball swung between 0.85 and 1.97 without end. Now the last layer takes what comes from inside in full and lets what is outside pull only slightly. The drag of the same ball settles smoothly.

## D393: The coarsest grid that will do, and a range where none will

`plan.rs` chooses. Halving a cube costs sixteen times as much, so it takes the coarsest grid that shows the thin layer at the surface: two cubes across for each unit of the root of the Reynolds number, and at least 16. If that does not fit, the flow is **fast**: whirls smaller than a cube are a model (Smagorinsky), and the answer is a range and not a number.

| Flow                          | Range                 |
| ----------------------------- | --------------------- |
| Fine                          | 5% to each side       |
| Fast, a part with sharp edges | 20% to each side      |
| Fast, a round part            | from half to 20% more |

The two fast rows rest on one shape each. A box in the wind came out 3 to 12% below the measured 1.05. A ball at a Reynolds number of 10,000 came out at 0.63, where about 0.4 is measured: the air stays on a round part longer than a coarse grid can show. More shapes have to follow before a range may be narrower.

- A run ends when the drag has stopped changing. One whose time runs out says so.
- Where a part is its own mirror image and the stream is slow, half or a quarter of the box is worked out.
- The steps can be done elsewhere, a batch at a time (`Stream::begin`). Only what counts towards the answer needs single precision; before that half will do. The last step and the count of what is unaccounted for are always done here, so a graphics processor is checked and not trusted.
- A flow through a part goes the same way (`Duct::begin`). It is steady at the end, so it has to stand still: two steps here may change the momentum of its cubes by next to nothing beside what pushes it (`Ducted::unaccounted`). A pipe gives 0.08%; steps done for oil that is a tenth thicker give 38%. After one step they give 0.1%, because how thick the fluid is shows only once what collided here has moved on.
- For a stream round a part the check covers the push and the mass, not how thick the fluid is: steps for oil a tenth thicker pass it, and give 6% more drag on a ball. Only comparing the shader with the engine shows that.
- Studies ask the graphics processor for both (`core/src/field_help.rs`). What it gives up, or what does not add up to 2%, is done again on the processor. With the shaders compiled for a processor, a ball in oil, a box in the wind and oil through a tube come within 0.1% of what the processor alone gives.
- Faster than three tenths of the speed of sound is refused.
- A perfectly even stream can go round a part alike on all sides for ever, with a fifth too little drag. So a stream fast enough for whirls begins slightly uneven.

**Through a part** (`Duct`): a place in each opening is named, and how much is pushed in at some of them. The channel is found by following the free cubes from there. If it gets out where no opening was named, the answer says where the part leaks. Openings have to lie flat on the box round the part. A straight piece before and behind lets the flow take its shape, and is not counted. How far off a fast flow through a duct is has not been measured, so it is refused.

**As a study** (`core/src/study/flow.rs`), asked through `StudyDesk` like any other. `material` is what flows, and air at 20 °C when nobody says.

- **Without an opening the stream comes from far away**, and the answer has the drag, the push across the stream and the highest speed. With `open` it goes through, and the answer has the pressure that this costs.
- **A drag or a pressure loss is a range**, and a limit is kept only when all of the range keeps it. For the push across the stream and the highest speed nobody has measured how far off they are, so a limit on them is always too close to say.
- **The app sees by itself whether a part has sharp edges all round** (`sharp`): where a face that looks at the stream ends at one that does not, and the corner between them is more than 40 degrees. A part more than twice as long as it is wide counts as round, which has the wider range.
- **Fast flow gets at most 12 cubes across.** A box came out 10% low on 8 cubes, 11% on 12 and 7% on 16. So the finest costs sixteen times the first and leaves the range as wide.
- **Another limit takes no new flow.** What is kept is what is shown: the numbers, the surface, and the space round the part with at most 24 cubes across it.
- Streams that act together are added before the flow is worked out, because twice the wind is not twice the drag.

## D394: Warm air is a second, smaller lattice

Seven numbers in a cube carry the warmth, the flow takes them along, and they lift the flow. A wall or a part is kept at a temperature, gives a number of watts, or lets nothing through.

**Warm parts in still air** (`Rising`): each part gives watts, is held warm, or lets nothing through, and the answer is how warm its surface gets, on the mean and at the hottest place. The box is open on all sides, so air comes in from below and leaves above.

- The grid needs one cube along the part for each unit of the fourth root of the Rayleigh number, at least 16, and 6 across the narrowest gap. A ball between Rayleigh numbers of 8,000 and 830,000 then gave off heat within 4% of the measured curve. A coarser grid is refused, and so is a wall thinner than a cube.
- Nothing counts as settled while the air in the box still takes up more than 2% of the heat. A shade without vents never settles, and the answer says so.
- **Left out: heat that parts radiate, and heat that goes through a shade.** Both cool a lamp. What it radiates may be as much as half of its heat, by a rough sum. So the answer is too hot, which is the careful side, and has to say so where it is shown.
- Air is taken as it is at 20 °C. No lamp with vents has been compared with a measured one.

**Water with a surface** (`Pour`): a cube holds air, water or the skin between them, and only cubes with a skin keep a count of their water (Körner and others, 2005). Air only presses. Water lies in a part up to a level, the part is tipped, and the answer is a row of pictures and how much has left.

- A swing of a tenth of the width of a box came out 1.3% slow. The front of a breaking dam comes 3 to 9% too early at three to four widths, on 16 to 64 cubes. The times of the experiment were taken from papers that quote it.
- No grid shows all of a splash, so the grid is the finest that fits, with 3 cubes across the thinnest wall.
- **Left out: surface tension, and that the part itself swings round.** So drops, thin films and a cup that is jerked are not right. A wave lower than about 3 cubes is lost in the steps of the grid.
- Water in and water out agree to a millionth. Walls are stepped, not cut, so a vessel holds about 1% more or less than it should.

**What is shut in and whirls** (`Whirl`): what fills a part turns as one piece at the start, the walls stand still, and it slows down. As a study, `of` names the fluid's own shape, the load is a `spin`, and `seconds` says when to look. The answer is the share of its energy of motion that is left.

- **Its energy is counted three ways**, as the physics charter asks of a flow: what is left, what its thickness turned into heat, and what carrying itself along took up. The last should be nothing. Each is worked out from the speeds alone, so together they check the lattice. For oil in a box of 100 mm, 40 cubes across, 1.1% is not accounted for and carrying took up 0.1%. On 16 cubes 13% is not, on 24 it is 4.6%, on 32 it is 2%, on 48 it is 0.6%.
- What is not accounted for is how far off the answer may be, so it is the range.
- **The speeds are the mean of two steps.** The lattice shakes to and fro from one step to the next. That has next to no energy, but slopes so steep that they were counted as heat: the later it was, the more, up to 2.5 times what was lost.
- At the start it slips along the walls, which no grid can show. The count begins when the outermost eighth has slowed.
- The last of it dies at 62.4 times ν / L², next to the 62.2 that a clamped plate's buckling number gives as the most.
- A whirl so fast that it would break up is refused, and nothing is known of a body that moves in the fluid.

**Propellers** (`Propeller`): by formula, not on the grid, so it takes no time. The blades are read off the model: how wide, how steep and how bent they are at each distance from the axis. Each ring of the disc pushes back as much air as its pieces of blade are pushed forward (Glauert; solved as Ning does, 2014).

- Compared with nine propellers of 9 to 11 inches measured at the University of Illinois, at 5,000 turns a minute, at rest and in flight. The pull was at most 12% off and the power 19%, as shares of what they are at rest. So the answer is a range of 15% and 20%.
- **How much those blades bend was not published.** One value for each of two families, and the drag of a section, were chosen to suit these measurements. So this is a fit, and a propeller of another kind may be further off.
- Refused: tips faster than six tenths of the speed of sound, and a stream so fast that it turns the propeller. A pump in its housing is not covered.

## D395: What is proved, and what is compared

| What                                                                                                                                                                                                                                                            | How                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| What a cube sends off arrives exactly once, for every size of box and whatever stands at its sides                                                                                                                                                              | Kani, `core/proofs/src/flow_proofs.rs`, on the source that ships                                       |
| A collision loses no mass, no momentum and no stress, in whole numbers. The solver runs the same code in single precision                                                                                                                                       | The same                                                                                               |
| No grid is larger than allowed or finer than needed, warm layers and vents get the cubes they need, nothing near the speed of sound gets an answer, nothing that is no number counts as settled, and what an answer rests on was worked out in single precision | The same                                                                                               |
| Water never touches air without a skin between them, and what one cube gains the other loses                                                                                                                                                                    | The same                                                                                               |
| What pushed on the part is what the air lost                                                                                                                                                                                                                    | Every answer counts the air by itself and says what is unaccounted for: 0.2 to 0.3% of the drag so far |
| A pipe, oil through a tube, a post, whirls behind it, a ball, a box in the wind, a warm room, a warm ball                                                                                                                                                       | `core/analysis/examples/flow.rs`, and `core/examples/flow_studies.rs` for whole studies, which CI runs |

How near a flow on a grid is to the true one is not proved, and no text may say so.

**Not there yet:** radiated heat, fast flow through a duct, the ground under a car, a finer grid only near the part, surface tension, a propeller near a body, pumps.
