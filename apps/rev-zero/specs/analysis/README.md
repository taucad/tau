# What is proved about an analysis

Strength, heat and flow in a part are worked out by a solver that is large, runs partly on a GPU, and rounds every number. No tool can prove that. So nothing here is about the solver. These files prove what a single cube of the grid does, and that a small check of the finished answer is enough. Why it is done this way: [the decisions](../../docs/decisions/analysis-check.md).

## Run it

```sh
scripts/specs.sh quick
(cd core && cargo run --release -p rev-zero-analysis --example checked -- ../specs/analysis/corpus)
```

The second line compares the Rust code. Its `--write` makes the problems of the corpus anew, and `node tools/formal/src/cli.ts update apps/rev-zero` from the repository's root then writes what Lean counts.

`expected.json` names the files and the axioms a theorem may rest on. Lean's own library is all they use.

## What holds

| Theorem                                   | In plain words                                                                                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `below`                                   | Any answer at all, even a guess, gives a number that the true answer's value is never under                                                                                                                            |
| `above`                                   | Any way of handing the load from cube to cube to where the part is held gives a number that it is never over                                                                                                           |
| `off`                                     | So the distance between the two numbers is the most the answer can be off, measured as energy                                                                                                                          |
| `off_at`, `reading`                       | The same for one single reading, such as how far a corner moves. It takes a second problem, with a load of one where the reading is taken                                                                              |
| `short`                                   | The lower number misses by exactly the energy of the error. A good answer therefore gives a tight bound                                                                                                                |
| `mix`, `stiffer`                          | When answers may be added or scaled in place of a new solve                                                                                                                                                            |
| `least_holds`, `most_holds`, `answer_off` | The same for a whole part: many cubes, several materials, air that cools, values that are given. It is about the very sums that the check adds up, and says that the truth lies between the two numbers made from them |
| `Elastic.least`, `reached`                | The strain energy of a solid cube with its nine inner modes, averaged over the cube, is what five small tables say once those modes have settled. For any material, wood and printed layers at any angle too           |
| `Elastic.work_is`                         | The work of forces that neither push nor turn the cube falls apart in the same way                                                                                                                                     |
| `firm_nonneg`, `firm_pays`                | How to find out, by taking away one square at a time, that a table never gives energy from nothing, and that a second one pays for whatever forces do on it. The check takes these steps for every material            |
| `solid_fair`, `flux_fair`                 | With that, `most_holds` may be used                                                                                                                                                                                    |
| `Cube.symmetric`, `balanced`, `nonneg`    | The basics for heat, charge and sound: the matrix is symmetric, what enters leaves, no energy from nothing                                                                                                             |
| `Cube.full_is`, `alike`, `work_is`        | The same tables for a flow of heat through a cube, for any material, and that they are the matrix above when it is alike in all directions                                                                             |
| `Cube.film_paid`                          | The bound for heat that flows into the air at a surface                                                                                                                                                                |
| `Flow.mass`, `Flow.momentum_*`            | What a flow collision aims at has exactly the mass and the momentum that came in, at every speed                                                                                                                       |

## What is assumed or not proved

- **The Rust code is compared with the proof, and not proved itself.** `Check.lean` defines the count, and `CheckOracle.lean` runs that definition on the problems in `corpus/`. `core/analysis/examples/checked.rs` counts the same problems in Rust, and every sum has to be equal. The numbers are whole on both sides, so equal means equal. There are ten problems, five of them wrong on purpose. The example also spoils answers of real parts and looks whether the truth stays inside the bounds.
- **What comes before the count** is not covered: which cube has which corners, which nodes are held, and which load acts where. The check takes these from the problem.
- **A few numbers are rounded before the count.** Loads, given values, films and how full a cube is become whole steps, which moves them by a hundred-thousandth of the largest at most, and by less than two millionths in every example. The bounds are exact for the rounded problem, and `Check::rounded` says by how much it differs.
- **The tables of a material** are worked out in Rust with numbers that are rounded outwards. For seven materials in `corpus/tables.trace` they are compared with the exact ones in steps of a millionth, and Lean decides whether what pays for them is enough, and that a billionth less is not.
- **The last steps after the count** use ordinary numbers and move each result outwards by one digit. That this is enough rests on the processor rounding to the nearest number, as IEEE 754 asks.
- **The true answer exists.** It does when the part is held, and `solve` refuses a part that is not.
- **The bound is about the grid**, and not about the world. It does not see that the cubes are too coarse, that the shape was simplified, or that the load or the material is wrong.
- **Hooke's law.** The material may differ by direction, but twice the load gives twice the movement. Rubber and metal that yields are not covered.
- **The average over a cube** is taken by Simpson's rule. `mean1_exact` proves that rule for each power up to the third against the known value `1 / (n + 1)`, and strain energy has second powers. That the known value is the integral is not proved here, because Lean's own library has no integrals.
- **Flow** is proved for exact numbers and for the aim of a collision only. A whole flow has no bound of this kind.
- **No result may say "safe".**

## Lighter shapes and fits

What the decisions on [lighter and better shapes](../../docs/decisions/shaping.md) rest on. The check of an answer does not use it.

- `Lighter.no_shape`, `least`: no shape of the same weight on the same grid gives way less than a number that any answer at all provides. It holds for loads that stay the same whatever is taken away, so not for a part's own weight. The code works that number out in ordinary double precision. It is not rounded safely yet, and nothing compares it with Lean.
- `Fits.between`, `always`: if every size is within its limits, the gap between parts is between its two worst cases. How often parts fit is not proved: it takes sizes to be off by chance, each on its own.
