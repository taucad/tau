# Decisions: heat

How warm a part gets: at rest, over time, by radiation, and while something melts. The engine under it is in [analyses.md](analyses.md), and what a study is in [studies.md](studies.md). The formulas and bands are H1 to H3, H5, H6 and Q6 of `research/rev0-analyses-charter.md` in Tau Brain.

## D385: A surface is kept at a temperature through rods to the first nodes inside, and a study counts from its coldest thing

A curved surface does not go through the nodes of the grid. Holding the nodes round it moves it by up to a cube, which gave a pipe wall 6 to 12% too much heat. So each piece of the surface is joined to the first nodes well inside, each by the material between the two, as if a rod of that length led there (`heat::kept`). It costs the solver nothing. A flat wall comes out exact wherever it lies, also one thinner than a cube. A pipe wall ten cubes thick comes out 1.5% low and one of twenty cubes 0.7%.

- **Where two parts meet inside a cube**, heat goes through one and then through the other, so what holds it back adds up. Counting the cube as the part it has most of gave 15% too much heat through a pad of 2 mm between two metals. Now it is 1%.
- **Radiation is counted by rays**, 128 from each piece of surface. A ray counts for both ends alike, so what one surface gives another one gets, however few rays there are. Its fourth power is replaced by its tangent, round after round.
- **Melting follows the heat in each node and not its temperature**, because at the melting point the temperature does not say how much has melted. A cube conducts like the solid until more than half of it has melted, and the front may move on while a step is being solved. Counting half-melted cubes as a mixture, one step behind, gave 4 to 13% too much ice. Now it is 0.6%.
- **Temperatures count from the coldest thing that the study names.** So a load that is solved alone finds zero all round it, and loads can be added.

## D386: Every answer says how many kelvin it can be off

In a part that conducts alike in all directions no cube ever passes heat the wrong way. So more heat at one place makes no place colder, and an answer can be judged by what it still owes: if some temperatures would give off at least that much everywhere, the answer is off by no more than they are (`heat::bound`). `specs/heat/Warm.lean` proves it for every grid and every solver. Rounding is taken to the bad side.

- **Over time errors only add up**, because each step looks at the temperatures at its end (backward Euler). For the same reason no step can make a place warmer than the warmest thing that touches it.
- **The bound is for this grid.** How far the grid is from the truth is an estimate: the study is solved on coarser cubes first, and the change from one grid to the next stands for what is still missing. Two coarse grids can agree by chance, so it takes three at least, and half of the change before the last one counts when that is larger. It stops at the first grid where this is within half the study's accuracy. A result shows the two numbers apart.
- **A material that conducts better one way than another** (a law that the study brings, seepage, an equation of one's own) does pass some heat the wrong way. It is compared with a part of the same shape and with the same films, whose material conducts alike in all directions and nowhere better (`heat::bound_at_rest`). What bounds that part bounds the real one at each place, through Cauchy's and Schwarz's rule: `specs/heat/Weaker.lean`. How well it conducts at least is found with exact fractions. The bound is wider, 1e-4 K where the other would say 1e-6 K, and it takes twice the memory.
- **The check of [analysis-check.md](analysis-check.md) is not called for heat.** It bounds the error as a mean over the part, and a study of heat asks for its hottest place. Studies of strength call it.
- **No bound is given** for a surface that radiates, for a flow in watts, and over time for a material that conducts better one way than another. The result says so, and such a number never says that a limit is kept by proof.

## D387: More heat costs no new solve, and steps in time are taken twice

- **Loads are solved at 1 W and added.** 60 W in place of 20 W, or another mix of loads, takes no solve. The prepared grid is kept when only a load or a temperature changes, so it holds neither; `heat_studies` asks 22 questions one after another and compares each answer with that of a new desk. A study with a surface that radiates is not linear and is solved whole.
- **Steps are short at first and then longer**, because a sudden change is fastest at its start. A study runs with some steps and again with twice as many, and takes the difference off once more. A block out of the oven came out 1.0% off with 16 and 32 steps on a coarse grid, and 2.4% off with 96 on a grid with fifty times the nodes, which took thirty times as long.
- **What is taken for granted is said in sentences**: a material that nobody has named, a specific heat that no source gives, surfaces that nothing is said about, and that parts which touch are as good as one piece.
- **Parts that reach into each other count as one piece.** Fins are often drawn right through the base they stand on. What lies inside another part is no surface, and a face that two parts share counts once. Before this rule the example's heat sink cooled through its buried faces too and came out 4 °C too cold.

- **What is chosen on the way is proved** (`heat/rules.rs`, `study/rules.rs`): that an error which is no number never looks small, that a study stops only after three grids and solving again comes to an end, when a melting step is done, that halving a surface ends, and that a face which two parts share counts for exactly one of them. The sums themselves are compared with known answers.
- **Water that seeps is asked as heat** (`study/seepage.rs`): pressure for temperature, and what flows for watts. So it has the same bound. The study says as `law` how easily water gets through, because the table of materials has no grains.
- **Water freezes in a study over time that names something colder than 0 °C.** It is solved whole. No bound is proved for it, so a limit on `frozen` is never called kept.

What is not in it: heat that moves with air or water (that is a film with a number that the study gives, or the flow lane), water that swells as it freezes, things other than water that melt (the table has no heat of melting for them), and parts that let water through unequally in one study.
