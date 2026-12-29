# Decisions: the check of an analysis

How an answer about strength or heat is checked before anyone sees it. What is proved: [specs/analysis](../../specs/analysis/README.md).

## D404: The answer is checked, and the check is proved

A proof of the whole solver is out of reach, and it would be about code that changes every week and runs on a GPU. So the solver is trusted with nothing. It hands over its answer, and a small check works out two numbers from it: one that the true value on this grid is never under, and one that it is never over. A wrong answer, from a fault in the solver or from a GPU that rounds badly, shows as two numbers that lie far apart.

The usual way is to look at what is left over in the equations and call it small. That says nothing about the error without knowing how soft the part is in its softest direction, which is as hard to find as the answer.

## D405: The upper number comes from forces, not from what is left over

The lower number is easy: every movement of the part gives one. For the upper number we look for forces instead: a share of the load for each cube, so that the shares add up to the load at every point that is not held. Each cube then says what those forces can store in it at most. That sum is the upper number (Prager and Synge, 1947, here for a grid).

- The shares are made from the solver's own answer, and the little that does not add up is handed from cube to cube to where the part is held. How they were made does not matter. Only that they add up, which is counted.
- Nothing is divided and nothing is estimated on the way. Both numbers are sums of squares, so whole numbers do, and rounding a stiffness up is always on the safe side.
- With forces that are exactly the solver's, the bound wastes nothing (`Elastic.cost_pull`).

## D406: One formula for a solid cube, in place of its table of numbers

The solver keeps 576 numbers for a cube, worked out with rounded arithmetic. The check does not read them. It uses a closed form with four stiffnesses: against a change of size, of shape, of a plate's size, and of one hourglass pattern. Lean proves that this is the energy of the cube with its inner modes settled. So a fault in the solver's table is found by the check too, and is not repeated in it.

## D407: The check counts in whole numbers

Rounding is what makes a proof about exact fractions useless for a program. So the check turns the problem and the answer into whole numbers first, and any answer may be rounded, because the bound holds for any answer. Then it adds up squares without rounding, in 128 bits. Only the last few steps, where the stiffnesses come in, use ordinary numbers, and each of those is moved outwards.

Whole numbers also make the comparison with Lean exact. A sum that does not fit is refused, and never wraps round.

## D408: What the check says, and how it is read

`check` gives `least` and `most`, and from them `off`: the energy of the error as a part of the energy of the answer, and its root, so that it compares with a stress or a movement. It is an average over the part. At one point the error can be larger. For one reading that matters, such as how far a shelf sinks, `reading` gives its own bound. It costs a second solve, with a load of one where the reading is taken.

- **It takes a fraction of a second**: 0.04 s for a bracket with 99,000 values, on four cores of a server.
- **A right answer has tight bounds, a poor one has wide ones.** What an answer leaves over travels a long way to where the part is held, and counts for more than it does in truth. A bracket solved to a thousandth is known to be within 2.8%, and to a millionth within 0.02%. So a result that is to carry a promise is solved to a millionth, which took the trial 63 steps in place of 39.
- **No upper number is an answer too.** When a piece of the part hangs on by an edge only, or the answer is nonsense, `most` is absent, and the result says that nobody knows how far off it is.
- **A material that differs by direction is refused** for now.
