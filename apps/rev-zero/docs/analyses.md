# Every kind of analysis

Rev0 works out whether a part holds, how hot it gets, how it rings, how air and water flow round it, and more. This page says how each kind is held against an answer that is known. The kinds come from `research/rev0-analyses-charter.md` in Tau Brain.

```sh
cd core && cargo run --release --example analyses           # all of them
cd core && cargo run --release --example analyses -- H1     # one, by its number
cd core && cargo run --release --example analyses -- --write # after a change that was meant
```

Each one asks as a person does. The engine draws a small part from its source, a study in JSON says what is asked, and the desk that the app uses answers. Then the example of the app that shows this kind is opened, and its own studies are answered too.

It fails when an answer leaves its band, when an example breaks one of its limits, and when [`content/analyses.json`](../content/analyses.json) says something else than was measured. That file is the list. It has the name, the known answer with its source, the band, what was measured, and what the example shows, or else what the kind waits for.

The lanes have checks of their own, with many more rows: `known`, `heat`, `heat_studies`, and others as they land. Those look at the engine from close by. This one looks at all of it from where a person stands.

## Adding one

A lane whose kind of study is ready takes its row out of `waiting.rs` in `core/examples/analyses/`, and puts it in a file for its subject with a function that asks a question and gives back what came out and what is known. Then run it with `--write` and read what changed in the list.

A band is taken from the charter. It may become narrower. It becomes wider only with a reason on this page.

## Where the known answers are from

Most are formulas, written out in the source beside the question. These are not:

| What                                                                 | Known                                                                         | From                                                                                                                                                                             |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stress beside a hole a fifth as wide as its plate                    | 3.156 times the pull, for a plate twice as long as it is wide                 | Worked out in two ways that agree to four digits: `scripts/hole_known.py`, and finite elements of second order                                                                   |
| Drag of a post between walls, Reynolds number 20                     | 5.5795, and a lift of 0.01062                                                 | [FeatFlow's benchmark 2D-1](https://wwwold.mathematik.tu-dortmund.de/~featflow/en/benchmarks/cfdbenchmarking/flow/dfg_benchmark1_re20.html), after M. Schäfer and S. Turek, 1996 |
| Heat that air carries through a square room, Rayleigh number 100,000 | 4.519 times what it would conduct                                             | G. de Vahl Davis, 1983, as [quoted beside another method](https://arxiv.org/pdf/physics/0305049)                                                                                 |
| What one square plate gives another one like it                      | 0.69 of what it gives off, when they are five times as wide as they are apart | The usual formula for the view factor, compared with a sum over both plates                                                                                                      |

**The hole.** Books give 3.14, from the curve that R. C. J. Howland worked out by hand in 1930 for an endless strip. We could not read his paper itself. An endless strip comes out at 3.153 here, and our plate at 3.156, so the check now uses that.

**Not looked up yet:** the published cases for rubber, antennas and the least material. Their lanes have not begun.

## What this does not show

- A known answer is known for a simple part. How near an answer for any other part is, the study says itself, and some of that is an estimate.
- Nothing here has run on a phone, and no other program has been asked the same questions yet.
- No answer says that something is safe.
