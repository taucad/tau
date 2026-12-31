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

- `each_law` never stops short, for every kind of part with any of its numbers missing, and for a pin of every role. Each law lies between pins that there are, and its sort is what its form says. A pin's law lies between that pin and another, and a leak is two laws that use current up: from the part's supply to the pin, and from the pin to the part's return. The part and one pin are proved apart, with numbers fixed but for a source's ohms.
- No pin is driven and read at once.
- No two rules have the same id.
- `may_move` is true only when the person allowed it and confirmed the bench, the board and its program are the right ones, and all four rules of safety have passed. "Not known" is no pass.

Assumed: every pin that a part names is in the list. The reader holds that (ELC-W2).

The ground is a pin: the minus of a source among the pins of the net that the file names. A net that a wire runs through lies on several metals, and only a source's minus says which one is nought.

`core/src/electric/` and `specs/electric/` are older and are about fields, magnets and circuits in time. `core/src/electronics/` and `specs/wiring/` are about circuits as parts, pins and wires.

Not proved: that a law is the right one for a part. That is the table in the charter, and a reviewer compares the two.

### D989: The app and a board share one crate, which has no standard library

`core/link` holds the table of a program, and later the frames between the app and a board. Both build it, so what is proved is what runs on each. The numbers of a table are whole millionths, because the chip of a Pico has no floating point and two ways of rounding would give two motions.

The evaluator in `table.rs` is laid out here and **not yet proved**: ELC-W8 proves it before a board reads one (`core/link/proofs.json` says so). Nothing in the app calls it.

## What touches what (ELC-W1)

Nothing is decided here yet.

## Circuits in USD (ELC-W2)

Nothing is decided here yet.

## The rules of wiring (ELC-W4)

### D915: How many volts a metal can have is worked out once, without a solve

A board may be armed only when no pin can get more than it survives. `bounds` in `core/src/protocol/wiring_rules.rs` says how many volts each metal can have in every declared state at once, from the list of `laws` alone, and `survives` reads it. What it cannot say is "not known", which does not arm.

It rests on one statement: everything but a source and a regulator only takes up power, so no single law carries more across a level, downward, than all that is put in above it. Along resistors the volts therefore rise by at most what is put in times the ohms. It is worked out by islands, with what parts use up as given currents, and by groups, with it as one more law that takes up power, and the nearer answer counts. A switch is never a way. A diode and a part that always takes some current keep a metal on one side only. A metal that a regulator holds can be lifted by what stands beside it. Nothing stands on such a metal: a source or a regulator whose minus or return is there makes its island "not known".

Proved in Lean, for any size (`specs/wiring/Bound.lean`): `crossing`, `most`, `most_kept`, `least`, `least_kept`.

Assumed, and not proved: what always hangs on a regulator's rail, which the model has as the least draw of the regulator's module, takes up what leaks into the rail. A capacitor to the ground or to a source starts at that metal. A diode, and a part whose least draw is above nought, carry some current whenever their first end is higher.

Not proved: that `bounds` is the Lean statement. It was read, and attacked with random small circuits that were solved exactly in their declared states (the charter has the counts). That `bounds` has an answer for every circuit is ELC-W4's Kani proof, still to write. The theorem is over fractions, and the code rounds.

## The words of a circuit (ELC-W6)

Nothing is decided here yet.

## The link (ELC-W8)

Nothing is decided here yet.
