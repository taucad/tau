# Decisions: lighter and better shapes

Which material in a part carries the load, and which could go. The charter is `research/rev0-analyses-charter.md` in Tau Brain, rows B1 to B5. `cargo run --release -p rev-zero-analysis --example lighter`, in `core`, compares it with a published beam. `cargo run --release --example shaping` checks a finished model.

## D400: Material moves to where the most work is done

`lighter` (`core/analysis/src/lighter.rs`) gives each cube of a part a share of material from 0 to 1, solves, moves material to the cubes where the most work is done, and begins again. A share in between costs more than it brings, so most cubes end up full or empty. This is the usual way (Bendsøe and Sigmund). It needs nothing but the engine: a share only counts as how full a cube is.

- **It is asked for a weight, and finds the stiffest shape.** The search does not look at stress. Whether a part holds is asked afterwards, of the finished shape.
- **Several loads count together, one at a time.** A bracket that is pushed down and then sideways is made for both.
- **What has to stay stays**, such as the metal round a screw.
- **Nothing gets thinner than about twice a given radius**, by averaging among neighbours. A border of cubes that are neither full nor empty stays behind, about one cube wide.
- **The charge for shares in between rises slowly.** The rounds without a charge give the number of D401.
- **Loads have to stay the same whatever goes.** So a part's own weight is not a load here, nor is a film or a spring.

Each round is solved only roughly, to a hundredth, going on from the round before. The published beam came out the same to 0.02% as with a thousandth, in less than half the steps.

| Part                                            | Ours   | Published program | Off    |
| ----------------------------------------------- | ------ | ----------------- | ------ |
| Beam with half its material, 60 x 20 cubes      | 217.50 | 216.81            | +0.32% |
| The same, 150 x 50 cubes                        | 220.14 | 219.52            | +0.28% |
| The same, 60 x 20, with shares in between freed | 165.11 | 164.42            | +0.42% |

The published numbers come from the program printed in Andreassen and others, 2011, which we ran in a translation to Python. The paper prints pictures only. Its elements are flat and stiffer than our cubes, which accounts for some of the difference.

## D401: Every lighter shape comes with a number that no shape can beat

The search may end in a shape that is good and not the best. So it also gives `least`: no shape of this weight on this grid gives way less than that. `Lighter.lean` proves the formula for every such shape at once, and for any answer that it is fed, so a poor answer gives a weak number and never a wrong one.

It is a floor, and not always near: it allows shares in between, which a real shape cannot have. For the beam it is 0.3% below what can be reached with shares in between, and 25% below the final shape. So the app may say "no shape of this weight can be more than so many times stiffer". It may not say "this is the best".

## D402: A lighter part comes back as bars between points, in a model with sliders

A cloud of shares can be looked at and not changed. So `bars` (`core/analysis/src/bars.rs`) lays round bars where the material was left, and the engine sizes them and moves their ends: a bar whose surface does more work for its weight gets thicker, and one that does little is taken out. `bars_model` (`core/src/shaping.rs`) writes them as a `.field` file, one line for each point and each bar, with a slider for the thickness and one for how softly they grow together. A person moves the sliders, and the assistant can take out a bar or move a point.

- **The finished model is what counts.** `cargo run --release --example shaping` builds it as the app does, and asks the engine about that surface on a grid twice as fine as the one it was found on.
- **A part that is the same on both sides stays so**, with the same bars left and right.
- **It gives a frame of bars, not plates.** Where a thin sheet would be best, bars are a detour. How much that costs is seen beside the number of D401.
- **Bars stay in the box round the part, not inside a part of another shape.** Holes and rounded outsides have to be cut by whoever goes on with the model.

An arm of 48 x 24 x 16 mm, pushed down and sideways, asked to keep 15% of its material:

| What                                               | Gives way, against the whole block |
| -------------------------------------------------- | ---------------------------------- |
| No shape of this weight can do better than         | 4.0 times                          |
| The finished model, 34 bars and 14.5% of the block | 8.2 times                          |
| A plain bar of that weight, by the formula         | 48 times                           |

Rejected: a smooth surface round the cloud. It follows the sheets better, and nobody could change it but by starting again.

## D403: Sizes, printing, balance and fits are worked out from what is there already

Four more questions about making a part. None needs a new solver.

**What a size does** (`core/analysis/src/size.rs`). One answer and how fast the surface moves with a size give how much further the part gives way for each millimetre, with no second solve. Material helps where the part is worked hard at its surface. `next_size` turns that into the next size to try, and the last size is always solved for, because the rate only holds near the size it was taken at.

- **It rests on a rate of the shape**, which a kernel gives for each corner of each triangle. Where the kernel has none, there is none here.
- **A surface that is held or loaded may not move**, and neither may there be a load on the inside, such as weight. Both would need terms of their own, and are refused until then.
- **The cubes have to be fine.** On cubes of 1 mm a rib of 4.4 mm was 5% off, and on 0.75 mm 2%.

| For each mm                   | One answer | Difference of two solves | Off   |
| ----------------------------- | ---------- | ------------------------ | ----- |
| A bar, how thick              | -2.56 mJ   | -2.58 mJ                 | -1.0% |
| The same, thicker at its foot | -1.91 mJ   | -1.93 mJ                 | -1.2% |
| A rib of 3 mm under a plate   | -1.07 mJ   | -1.10 mJ                 | -2.1% |
| The same, 4.4 mm              | -0.53 mJ   | -0.54 mJ                 | -1.7% |

The thinnest rib that keeps the end of that plate within 0.05 mm was found in two solves.

**Warping** (`core/analysis/src/printed.rs`). The part is built up on its grid, some layers at a time. Each layer is laid down as drawn, shrinks, and is held back by what is under it, and all of that is added up. While the bed holds, the foot stays flat. When it lets go, what it held with is taken away.

- **When the part comes off the bed decides nearly everything.** The strip below warps 1.97 mm when it comes off after its first layer, and 0.04 mm when it stays on to the end. So the app has to ask, or show both. It may not give one number as if the bed did not matter.
- **How much a layer shrinks is a property of the material and the printer**, and no more than an estimate.
- **Plastic that creeps, a warm chamber and supports are not in it.** A piece that starts in the air is laid down when the part reaches it, and one that is never reached is refused.

| Printed plate, 0.24% shrinkage          | Ours    | Formula for layers | Off   |
| --------------------------------------- | ------- | ------------------ | ----- |
| 40 x 8 x 4 mm, off the bed after 0.5 mm | 1.97 mm | 1.97 mm            | -0.2% |
| The same, after 1 mm                    | 1.23 mm | 1.23 mm            | +0.0% |
| The same, after 2 mm                    | 0.53 mm | 0.51 mm            | +2.8% |
| 64 x 64 x 6 mm, after 2 mm              | 2.58 mm | 2.58 mm            | +0.2% |

The formula knows no edges, so it is best for a part that is much longer than high.

**Balance** (`core/analysis/src/balance.rs`). Weight, the slope at which a part falls over, how deep it floats and which way water turns it come from its triangles, exactly but for rounding. A cone, a lamp, a plank and a steel boat agree with their formulas to 0.02%. Cubes are used for one thing only: to find which hollows stay dry until water comes over their rim. They err towards water that comes in too soon, by up to about two cubes. A gap narrower than a cube counts as closed.

**Balance and printing are studies** (`core/src/study/balance.rs`, `core/src/study/printing.rs`), so the app, the assistant and a script ask them like heat. `cargo run --release --example making_studies` compares them with formulas.

- **A study of `balance`** says what the parts weigh together and at which slope they fall over. With `floats` it says how they lie in water: how many times its own weight the water can carry, how deep it lies, how far it leans, and how far it can be pushed over and still come back. Where parts reach into each other, the place counts once.
- **A study of `printing`** gives a range, from staying on the bed to the end to coming off at 2 mm, unless the study says when with `sticks`. Both are drawn. A limit counts as kept only when all of the range keeps it with half to spare, because a printer can easily be half of it off.
- **It is worked out for layers of 0.2 mm.** The cubes are larger, so each study is solved twice, on cubes and on cubes twice as large, and goes on by what that changes. Without this a plate came out 29% too flat, and now 5 to 17%.
- **A layer shrinks from where its plastic turns hard**, which the table of materials knows for PLA, PETG, ABS and polycarbonate. Plastics with crystals, such as nylon, shrink as those grow, and are refused.
- **Whether a rim fills is found on cubes**, about 1 mm for a boat of 200 mm. How far it can heel comes out 1% low there.

**Fits** (`core/analysis/src/fits.rs`). The worst case takes every size at its worst at once, and `Fits.lean` proves that no part within its limits is outside it. How often parts fit takes sizes to be off by chance, each on its own and evenly to both sides. That agrees with a million pins and holes made by chance to 0.4%. A workshop whose tool wears does not work like that, so this one is an estimate and the worst case is not.

## D404: A study finds the least material that still holds

`lighter` is asked for a weight and finds the stiffest shape (D400). A person asks the other way round: how little is enough. A study of `lightest` (`core/src/study/lightest.rs`) gets limits on `safety` or `bend` and tries one share of the material after the other. Without a limit it asks for three times the load, and says so.

- **What is judged is the shape, not the cloud.** What came out as more than half stays, the rest goes, and that is solved again. A piece that hangs on nothing is no part of it, and a shape that lost its hold is too little.
- **Then its least useful cubes go**, as many as the limits allow. A shape gains or loses a whole strut from one share to the next, and this lies between.
- **It ends within a twentieth of the limit**, or when what is too little and what is enough are next to each other. The answer is always one that was solved and kept the limits (`a_lighter_shape_is_looked_for_between_the_two`).
- **What is pushed stays**, and a load on the inside, such as weight, is refused: it would go away with the part.
- **Its stress is not said to be sure.** The shape has steps as large as its cubes. So `safety` is told without how far off it is and without a verdict, and the study says to draw the part and to check that with a study of strength.
- **It takes 10 to 20 seconds** on four cores, so its cubes are few (7,000) and the charge rises faster than in D400.

`light-hook` is a block of 8 g of which about 1 g carries 5 kg three times over. The first block was four times as heavy, and what it needed was thinner than a cube, so the search ended 30% above its limit. A study that ends far from its limit needs a smaller block or finer cubes. Two loads that act one at a time are two mixes.

Rejected for now: handing over the bars of D402 as a model from the study. The study is the question, and the model is a change that a person has to ask for.

## What is proved, and what is compared

| What                                                                                                                                                                                | How                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A cube never has less than nothing or more than it holds, moves a little at a time, keeps what it must; a higher price never buys more; a search ends; a bar never turns inside out | Kani, `core/proofs/src/lighter_proofs.rs`, on the source that ships                                                                                                                         |
| No shape of the weight beats `least`                                                                                                                                                | Lean, `specs/analysis/Lighter.lean`, for exact numbers. The code sums in double precision and is not rounded safely yet                                                                     |
| The code gives that formula                                                                                                                                                         | Not proved. `examples/lighter.rs` tries every way to leave out half of twelve cubes, and none that holds together beats it                                                                  |
| How stiff the result is                                                                                                                                                             | Compared with the published program, within 2%                                                                                                                                              |
| A printed part always grows to its top, and stops at the height where it comes off the bed                                                                                          | Kani, `core/proofs/src/printed_proofs.rs`                                                                                                                                                   |
| The search for a size never leaves the slider                                                                                                                                       | Kani, `core/proofs/src/size_proofs.rs`                                                                                                                                                      |
| No part within its limits is outside the worst case                                                                                                                                 | Lean, `specs/analysis/Fits.lean`, for exact numbers. Nothing ties the code to it yet                                                                                                        |
| Which angle is tried next, what comes back in water, what is weighed twice, in what steps a print is solved                                                                         | Kani, `core/proofs/src/study_places.rs`                                                                                                                                                     |
| What a size does, warping, balance and how often parts fit                                                                                                                          | Not proved. Compared with formulas in `examples/printed.rs` (within 20%), with a second solve in `examples/size.rs` (within 5%) and `examples/balance.rs` (within 1%, the rim of a boat 7%) |
