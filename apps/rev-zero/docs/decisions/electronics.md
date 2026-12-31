# Decisions: circuits

A circuit is a kind of model like any other: parts and what joins them, tests that run again only for what an edit changed, and a board on the desk that moves when the person allows it. Why it is as it is: the charter in taucad/tau-brain (`research/rev0-electronics-charter.md`), whose own decisions are the `ELC-D` that the code names.

**The numbers D900 to D999 are provisional.** The program's owner hands out blocks of numbers and could not be reached when this page was laid out. Until they confirm the block, nothing outside electronics may lean on one of these numbers.

Each package writes its own section and no other.

| Package | Makes                                                             | Numbers      |
| ------- | ----------------------------------------------------------------- | ------------ |
| ELC-W17 | The types, the laws of each part, the table of a program          | D988 to D989 |
| ELC-W1  | What touches what, wired as meant, islands, what is plugged where | D900 to D904 |
| ELC-W2  | Circuits in USD, and a program as its table                       | D905 to D909 |
| ELC-W4  | The rules of wiring                                               | D915 to D919 |
| ELC-W6  | The words of a circuit in Lean                                    | D930 to D934 |
| ELC-W8  | The link between the app and a board                              | D940 to D949 |

## The ground (ELC-W17)

### D988: A circuit is plain data, and one function says what its laws are

What proved functions read is one file without dependencies, `core/src/protocol/circuit.rs`. A part, a pin and a net are their places in its lists, and nothing in it has a name in words. `core/src/electronics/model.rs` has the same circuit with what a person reads beside it: paths, names, and where each number is from.

`laws` says for every kind of part and of pin what its laws are, and whether each is an edge, a load or a hold. The islands, their names, the rules and the way to a solver all begin from its list, so none of them can leave out a law that another reads. `each_law` hands out the same laws one at a time, because Kani runs out of memory on a list that grows.

Proved with Kani (`core/proofs/src/circuit.rs`):

- `each_law` never stops short, for every kind of part with any of its numbers missing, and for a pin of every role. Each law lies between pins that there are, and its sort is what its form says. The part and one pin are proved apart, with numbers fixed but for a source's ohms.
- No pin is driven and read at once.
- No two rules have the same id.
- `may_move` is true only when the person allowed it and confirmed the bench, the board and its program are the right ones, and all four rules of safety have passed. "Not known" is no pass.

Assumed: every pin that a part names is in the list. The reader holds that (ELC-W2).

Not proved: that a law is the right one for a part. That is the table in the charter, and a reviewer compares the two.

### D989: The app and a board share one crate, which has no standard library

`core/link` holds the table of a program, and later the frames between the app and a board. Both build it, so what is proved is what runs on each. The numbers of a table are whole millionths, because the chip of a Pico has no floating point and two ways of rounding would give two motions.

The evaluator in `table.rs` is laid out here and **not yet proved**: ELC-W8 proves it before a board reads one (`core/link/proofs.json` says so). Nothing in the app calls it.

## What touches what (ELC-W1)

Nothing is decided here yet.

## Circuits in USD (ELC-W2)

Nothing is decided here yet.

## The rules of wiring (ELC-W4)

Nothing is decided here yet.

## The words of a circuit (ELC-W6)

Nothing is decided here yet.

## The link (ELC-W8)

Nothing is decided here yet.
