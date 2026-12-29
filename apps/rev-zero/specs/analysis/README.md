# What is proved about an analysis

Strength, heat and flow in a part are worked out by a solver that is large, runs partly on a GPU, and rounds every number. No tool can prove that. So nothing here is about the solver. These files prove what a single cube of the grid does, and why a small check of the finished answer is enough. Why it is done this way: [the decisions](../../docs/decisions/analysis-check.md).

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the files and the axioms a theorem may rest on. Lean's own library is all they use.

## What holds

| Theorem                                | In plain words                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `below`                                | Any answer at all, even a guess, gives a number that the true answer's value is never under                                                  |
| `above`                                | Any way of handing the load from cube to cube to where the part is held gives a number that it is never over                                 |
| `off`                                  | So the distance between the two numbers is the most the answer can be off, measured as energy                                                |
| `off_at`                               | The same for one single reading, such as how far a corner moves                                                                              |
| `short`                                | The lower number misses by exactly the energy of the error. A good answer therefore gives a tight bound                                      |
| `mix`, `stiffer`                       | When answers may be added or scaled in place of a new solve                                                                                  |
| `Elastic.full_is`, `least`, `reached`  | The strain energy of a solid cube with its nine inner modes, averaged over the cube, is a short sum of squares once those modes have settled |
| `Elastic.stiff_positive`, `nonneg`     | For every material that resists a change of size and of shape, a solid cube never gives energy from nothing                                  |
| `Elastic.pull_balanced`, `symmetric`   | A cube does not push or turn itself, and what one corner does to another comes back the same                                                 |
| `Elastic.paid`, `cost_pull`            | The most that balanced forces can store in a solid cube, and that this bound wastes nothing. It is what `above` adds up                      |
| `Cube.symmetric`, `balanced`, `nonneg` | The same basics for heat, charge and sound: the matrix is symmetric, what enters leaves, no energy from nothing                              |
| `Cube.paid`, `film_paid`               | The same bound for a flow of heat through a cube, and into the air at a surface                                                              |
| `Lighter.no_shape`, `least`            | No shape of the same weight on the same grid gives way less than a number that any answer at all provides                                    |
| `Fits.between`, `always`               | If every size is within its limits, the gap between parts is between its two worst cases                                                     |
| `Flow.mass`, `Flow.momentum_*`         | What a flow collision aims at has exactly the mass and the momentum that came in, at every speed                                             |

## What is assumed or not proved

- **Nothing ties these files to the Rust code yet.** The check in `core/analysis/src/check.rs` is written next, and is compared with a Lean version of itself. Until it is in, no result may claim a bound from here.
- **The numbers are exact fractions.** A computer rounds. The check gets round that with whole numbers, and rounds only its last few steps, always to the unfavourable side.
- **The bound is about the grid**, and not about the world. It does not see that the cubes are too coarse, that the shape was simplified, or that the load or the material is wrong.
- **How good a lighter shape can be** is worked out in ordinary double precision, by the formula of `Lighter.least`. It is not rounded safely yet, and nothing compares the code with Lean. It holds for loads that stay the same whatever is taken away, so not for a part's own weight.
- **How often parts fit** is not proved. It rests on sizes that are off by chance, each on its own. Only the worst case is proved, and nothing compares the code with it.
- **Hooke's law, alike in all directions.** Wood and printed layers are stiffer one way than another. `Elastic` does not cover them.
- **The average over a cube** is taken by Simpson's rule. `mean1_exact` proves that rule for each power up to the third against the known value `1 / (n + 1)`, and strain energy has second powers. That the known value is the integral is not proved here, because Lean's own library has no integrals.
- **Flow** is proved for exact numbers and for the aim of a collision only. A whole flow has no bound of this kind.
- **No result may say "safe".**
