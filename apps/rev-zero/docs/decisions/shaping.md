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

## What is proved, and what is compared

| What                                                                                                                                                                                | How                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A cube never has less than nothing or more than it holds, moves a little at a time, keeps what it must; a higher price never buys more; a search ends; a bar never turns inside out | Kani, `core/proofs/src/lighter_proofs.rs`, on the source that ships                                                        |
| No shape of the weight beats `least`                                                                                                                                                | Lean, `specs/analysis/Lighter.lean`, for exact numbers. The code sums in double precision and is not rounded safely yet    |
| The code gives that formula                                                                                                                                                         | Not proved. `examples/lighter.rs` tries every way to leave out half of twelve cubes, and none that holds together beats it |
| How stiff the result is                                                                                                                                                             | Compared with the published program, within 2%                                                                             |
