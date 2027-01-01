# Decisions: circuits

A circuit is a kind of model like any other: parts and what joins them, tests that run again only for what an edit changed, and a board on the desk that moves when the person allows it. Why it is as it is: the charter in taucad/tau-brain (`research/rev0-electronics-charter.md`), whose own decisions are the `ELC-D` that the code names.

**The numbers D900 to D999 are provisional.** The program's owner hands out blocks of numbers and could not be reached when this page was laid out. Until they confirm the block, nothing outside electronics may lean on one of these numbers.

Each package writes its own section and no other.

| Package | Makes                                                              | Numbers      |
| ------- | ------------------------------------------------------------------ | ------------ |
| ELC-W17 | The types, the laws of each part, the table of a program           | D988 to D989 |
| ELC-W1  | What touches what, wired as meant, islands, what is plugged where  | D900 to D904 |
| ELC-W2  | Circuits in USD, and a program as its table                        | D905 to D909 |
| ELC-W3  | The parts that come with the app, and the worked example           | D910 to D914 |
| ELC-W4  | The rules of wiring                                                | D915 to D919 |
| ELC-W5  | Circuits worked out at rest                                        | D920 to D927 |
| ELC-W20 | Amperes of pins, warmth, the first moment, one fault at a time     | D928 to D929 |
| ELC-W6  | The words of a circuit in Lean                                     | D930 to D934 |
| ELC-W7  | A trial in which a program moves a servo                           | D935 to D939 |
| ELC-W8  | The link between the app and a board                               | D940 to D949 |
| ELC-W9  | The firmware of the Pico W                                         | D950 to D954 |
| ELC-W10 | The bench in the app: when a board may move, and its panel         | D955 to D965 |
| ELC-W11 | The assistant's tools for circuits, and the assistant at the bench | D966 to D969 |
| ELC-W12 | Circuits written as scripts, in tscircuit's words                  | D970 to D974 |
| ELC-W18 | The tests of a circuit in the checklist                            | D990 to D994 |

## The ground (ELC-W17)

### D988: A circuit is plain data, and one function says what its laws are

What proved functions read is one file without dependencies, `core/src/protocol/circuit.rs`. A part, a pin and a net are their places in its lists, and nothing in it has a name in words. `core/src/electronics/model.rs` has the same circuit with what a person reads beside it: paths, names, and where each number is from.

`laws` says for every kind of part and of pin what its laws are, and whether each is an edge, a load or a hold. The islands, their names, the rules and the way to a solver all begin from its list, so none of them can leave out a law that another reads. `each_law` hands out the same laws one at a time, because Kani runs out of memory on a list that grows.

Proved with Kani (`core/proofs/src/circuit.rs`):

- `each_law` never stops short, for every kind of part with any of its numbers missing, and for a pin of every role. Each law lies between pins that there are, and its sort is what its form says. A pin's law lies between that pin and another, and a leak is two laws that use current up: from the part's supply to the pin, and from the pin to the part's return. The part and one pin are proved apart, with numbers fixed but for a source's ohms.
- No pin is driven and read at once.
- No two rules have the same id.
- `may_move` is true only when the person allowed it and confirmed the bench, the board and its program are the right ones, all four rules of safety have passed, and it is wired as meant where nets say what is meant (D965). "Not known" is no pass.

Assumed: every pin that a part names is in the list. The reader holds that (ELC-W2).

The ground is a pin: the minus of a source among the pins of the net that the file names. A net that a wire runs through lies on several metals, and only a source's minus says which one is nought.

`core/src/electric/` and `specs/electric/` are older and are about fields, magnets and circuits in time. `core/src/electronics/` and `specs/wiring/` are about circuits as parts, pins and wires.

Not proved: that a law is the right one for a part. That is the table in the charter, and a reviewer compares the two.

### D989: The app and a board share one crate, which has no standard library

`core/link` holds the table of a program, and later the frames between the app and a board. Both build it, so what is proved is what runs on each. The numbers of a table are whole millionths, because the chip of a Pico has no floating point and two ways of rounding would give two motions.

The evaluator in `table.rs` is laid out here and **not yet proved**: ELC-W8 proves it before a board reads one (`core/link/proofs.json` says so). Nothing in the app calls it.

## What touches what (ELC-W1)

The rules are in `core/src/protocol/wiring.rs`, and the files `joined`, `islands`, `keys`, `placing` and `plugged` in `core/src/electronics` put names and places to them. `core/examples/electronics_bench.rs` builds the worked example and holds what the core says of it against a kept text.

### D900: What touches is worked out pin by pin, and "as meant" names each break once

A seat, a join inside a part and a wire each make one set of two. Without the wires the sets are metals. "Wired as meant" compares the sets that are built with those that nets and the insides of parts ask for, on the pins of real parts. A set that is broken into three pieces gives two sentences, not one for every pair. A pin that no net names is meant to touch nothing, so a bridge between two unused pins is found. Nets that share a pin are one net: that is how a net goes on inside another circuit.

The verdict means something only where a circuit says both. `says_both` asks that first.

### D901: An island is worked out over every state, and a regulator with a floating return is a law inside its island

Metals that are not held and that edges join, in any state, are one island. Each is handed out after those that it reads.

A regulator's input reads the islands at its output. Its return, when nothing holds it, lies in one island with its output, and that is no reading. Where the input and the output are in one island there is a circle, which is refused with the regulators on it.

A module that states its draw states all that it takes at its supply, and that covers what its pins give (`laws` in `circuit.rs` counts it so). So a signal pin of the Pico does not make the supply read the signal. If it did, a longer signal wire would rename the supply's island for nothing.

**Known and open:** a board whose ground comes by a wire has no held return. A capacitor between its supply and its ground then joins input and output, and the circuit is refused although nothing is wrong with it. The ground would have to be the regulator's return and not the source's minus. That touches the bound of `survives` too, so it is not changed here.

### D902: A name has what an answer can depend on, and says so field by field

`keys.rs` takes every type apart without a "rest", so a new field does not compile until somebody decides. Lines are put into one order by what they say, and sets are numbered as they come, so neither the order of a file nor the places in its lists are in a name. A pin is its number when it has one, whatever the others have. Two pins with one number are called by their names too.

An island's name has three things that the charter's list leaves out:

- what a channel lets its pin do, since a pin that may be let go has one state more;
- for a load that reaches into another island, whether anything holds that one: always, in some states or never. A servo whose brown wire is out takes nothing through the red one either, so the answer of the red one's island changes;
- the holds from its edge down to the ground.

A net's name has its nominal volts, and every name has whether a number is assumed, because a result says how many are. A name that has too much is slow and never wrong.

### D903: A pin is in the hole that it stands over, and a wire goes where nothing lies

A pin is in a hole when it stands within 0.6 mm of its middle on each axis, and from 0.5 mm below its top to 4 mm above. A part is put by one pin and the others follow. A wire takes a free hole of the strip, the nearest to where its other end goes. A hole between the pins of a part that is plugged in is under that part and is not taken. A pin that is in no board, such as a servo's, takes the wire itself.

### D904: The list for the bench has one line for a part and one for a wire

A part with many pins is said by its first and its last, which fix where it sits and which way round. Every seat is counted.

### What is proved

With Kani, over the source that ships. Each bound is of how much there is at once:

| What                                                                                                                                            | Bound                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| A join joins two sets and no other, from any sets, so any number of joins is right                                                              | 6 pins                                                 |
| Numbers name the same sets, without a gap                                                                                                       | 6 pins                                                 |
| `sets` and `wanted` are the least that agree with every join, wire and net                                                                      | 3 pins                                                 |
| Nothing is named exactly when no set is broken, what is named is a break, and each broken-off piece is named once (both ways round, "as meant") | 5 pins                                                 |
| Held metals, islands and what is reached are what the laws ask for and no more                                                                  | 4 metals and 2 laws, 3 and 2 for what is reached       |
| What a module's stated draw covers, its pins and what else is inside it, is not read a second time, and all else is                             | any one law, a regulator alone or in a module          |
| Every metal with a law has one island                                                                                                           | 4 metals, 2 laws                                       |
| What is held with every switch open and every channel unarmed is held in every state                                                            | 3 metals, 2 laws                                       |
| An island comes after those that it reads, or the circle that is named is one                                                                   | 3 islands, 3 readings                                  |
| A name is handed the name of every island that it reads                                                                                         | 3 islands                                              |
| Lines and sets come out the same from any order and any numbering, and nothing is lost                                                          | 3 lines, 4 ends                                        |
| No two pins of a part are called the same                                                                                                       | 3 pins                                                 |
| A part that is put by a pin has that pin in the hole, rounding and all                                                                          | any two places within 10 m, each axis                  |
| Seats, holes and lines of the list, as D903 and D904 say                                                                                        | one pin and two holes; two holes; any two lines so far |

With Lean, for any size (`specs/electronics/Islands.lean`): each island is solved alone, the answers fit together, and an answer stands while its island's laws and the volts at its edge do.

Not proved: that `keys.rs` writes every field that an answer reads. The compiler holds that none is forgotten, not that one that is left out was rightly left out. Nor that two contents have two names, which rests on SHA-256. `meant`, `islands` and `sets` as wholes, for large circuits, rest on their proved pieces and on the kept example.

## Circuits in USD (ELC-W2)

`Model::from_usd` reads the circuits of a stage, `Written::to_usd` writes one, and `Program::table` turns a program into the table of a board. The example `electronics_usd` reads the worked example of the charter, writes it, reads it again and plants mistakes in it; its kept result is `core/examples/electronics_usd/result.txt`.

### D905: The names are in one file, and other programs get them as a schema

`core/src/electronics/names.rs` has the 104 names of version 1 in eleven schemas, each with its type, its words and one sentence. `content/schema/tauElec/write.sh` writes `generatedSchema.usda` and `plugInfo.json` from it, which Pixar's library loads without any code of ours. The head of `generatedSchema.usda` says how to read a circuit. `names.txt` beside it is the frozen list: a name is never changed or taken away, and a new one is a new version. The example fails when the three differ.

The names that a file gives its own values begin with `tau:elec:value:` and are in no schema.

### D906: An unknown name is refused, and a newer file is only looked at

A name under `tau:elec:` that is not in the list is refused with its prim, in the whole stage and before anything else is said, since what it leaves missing would only hide it. A name that is known but means nothing where it stands is told in the line of what had no effect, as for every other file. A circuit of a newer version is not read at all: its prim is named and none of its tests runs.

The role of a net inside a part is an exception and is told to nobody: it means nothing, and every strip of a breadboard has one.

### D907: The reader asks once, and nothing after it asks again

What a part must have and what each number may be is in `usd/rules.rs`. After it no law of a part is missing for want of a number, a regulator and a servo are `Fair` as `Electronics.lean` takes them, and a driven pin gives what it says within its limit. The volts of a rail are not known before a solve, so that a pin's high is not above them is asked only where the pin of its domain states `tau:elec:pin:voltage`.

A number's `source` and `assumed` come from the attribute, else from its pin, else from its part, and on outwards to the circuit. A part inside a module so has the source of the module.

Which pin stands over which hole is not decided here. The caller gives the function, and a pin that names its own seat keeps it. A net or a seat that names a pin of a part that only a script knows keeps the prim and the name.

Proved with Kani (`core/proofs/src/electronics_usd.rs`): the versions, the ranges, the laws of each kind, regulator, servo, pins, a net's role, that one join makes one of exactly two sets, the ground (D967), and the channels. Products of two numbers are asked of a few numbers, not of all: the tolerance, torque times speed, and ohms times the limit.

Not proved: that the reader takes the right attribute for a number. The example holds its parts, pins and joins against the design's.

### D908: What is written is the whole circuit in one layer, and is read again before it is given

The writer writes every part out, without references, and only what differs from what holds anyway. It then reads its own text, and gives nothing when that is not the same circuit to the bit. A drive has 32 bits in USD, so its torque may differ by a millionth part. Joints stand there with their limits and drive alone. The bodies and shapes stay in the files that they came from, so a check of physics finds no body at that joint.

### D909: How far a program can go is worked out before it runs

`program/reach.rs` gives the least and the most of every value, whatever a person asks and however long it takes. A sum, a product, a least or a most of two spans has its ends at the ends of the spans, and so has a division whose divisor cannot be nought. One whose divisor can be nought can come out anywhere. A wave whose reach leaves the pulses that a servo takes is refused, with both ranges.

A value that states no least or no most has the table's bound there, also where its reach is less. So the worked example's program is 112 bytes with the sum `f89835bc0c3652245444eb3524d42ae4`. With the servo's 0.5 and 2.4 ms stated on the pulse it is the table that `core/link` is proved with, `b591d34c86afb1958e78fa05578236f9`.

Proved: sums, differences, least and most for all numbers; the two steps of the worked example that multiply and divide, for every angle; that a value stays in reach from tick to tick when what is wanted of it is; and that a number is counted within the bound, or refused.

Not proved: the same for every product and every quotient, which Kani does not finish, and that the steps of a table are the formula as it was read. For the first the argument is that each only rises or only falls in either number while the other stands still. The example ran 20,000 made-up programs, with 2.9 million numbers, and none left its reach.

## The parts that come with the app (ELC-W3)

`content/electronics` has a breadboard with 830 holes, a Pico WH, an SG90 servo, a jumper, a USB port and a supply of 5 V of its own (D967). `content/examples/servo-on-a-pico` is made of them. `core/examples/electronics_library.rs` opens it as the app does and holds the result against `electronics_library.txt`, which lists where every number is from.

### D910: Every project has the parts in its folder `electronics`

The core holds the files and hands them out where a project has none of that name, as it does for the materials. An assembly refers to `./electronics/sg90.usda`, and a file of the project's own at that path takes its place. An installed app so has its own version of a part: a file that is sent to somebody with another version reads that one's numbers.

`scripts/electronics.py` writes the breadboard and the Pico, which are the same lines many times over. The other files are written by hand.

### D911: A number is from a sheet, or it is assumed and says why

"Assumed" wins over a source: a reason for a guess is no sheet. The check fails for a number with neither. The example has 269 numbers, of which 42 are assumed, 26 of them the resistance of the Pico's pads. The ones that matter most are the servo's current when it stalls (0.65 A), the cable's 0.25 ohms, what the Pico takes, and 0.02 ohms for a contact. No maker prints them, and a measurement has to settle them.

Three numbers of the design had no source and are other ones here. A jumper has 0.205 mm² of copper (24 AWG), not 0.13. The Pico's diode loses 0.34 V, not 0.35. The breadboard bears 36 V and 2 A by its maker. The voltages that the charter worked out move a little with them.

### D912: A jumper is drawn by the core, from seat to seat

A jumper's file has no shape. The core draws it as it draws a tendon, straight out of each seat and bent over in between, so it follows when a hole is changed. It is a cord to look at: it weighs nothing, pushes nothing and is left out of physics. Its ohms come from its stated length and not from the drawn one.

A pin of the board opens upwards, along the Z of its prim, and a seated part finds its holes only on a board that lies flat.

### D913: The app asks one function what to say of a circuit

`Engine.circuits` gives what is plugged where, what is not as meant, how each of the thirteen rules stands, and how many numbers are assumed. It reads the stage anew each time. `core/src/electronics/open.rs` puts names to the answers and decides nothing. No screen calls it yet.

A value of a board's program looks like a value that an assembly shares and is none: only the board works it out, so the reader of shared values passes it over.

### D914: The program states the pulse that the servo's sheet has

The sheet has 0.5 ms at the one end and 2.4 ms at the other. The library's servo states them, and the example's program states them as the least and most of its pulse. So its table is the one that `core/link` is proved with, 112 bytes with the sum `b591d34c86afb1958e78fa05578236f9`. The charter's own file states no ends and keeps the sum in D909.

**Sheets differ.** Another seller of the same servo prints 1 to 2 ms. A servo of that kind would be pushed against its stop. The first motion of a real one should begin in the middle and go outwards slowly.

### What is proved, and what is not

Proved with Kani (`core/proofs/src/library.rs`): a guess never counts as a known number; a jumper stands 12 to 60 mm out of its seats, whatever it is asked for; every place on it lies between its four points, and it begins and ends in its seats.

Held by the example, and proved for nothing else: the example opens with its ten parts and no warning, the wires end in their seats, it is wired as meant, all thirteen rules pass and the board may move. With the red wire in the 3.3 V, the brown one out of the ground, or the orange one in the next hole or in the 5 V, it may not.

Not proved:

- **That a number is what its sheet says.** The check sees that there is a source. A person has to read it.
- That the shapes have their real sizes everywhere. Outlines are from the sheets, and details are drawn by eye.
- That wiring which is not as meant stops the board is no rule of safety, since all four pass with the orange wire in the 5 V. The bench asks it apart (D965).
- Anything on a real bench, or on a screen: the Swift line that lists the example has not been compiled here, and its picture is still missing.

## The rules of wiring (ELC-W4)

### D915: How many volts a metal can have is worked out once, without a solve

A board may be armed only when no pin can get more than it survives. `bounds` in `core/src/protocol/wiring_rules.rs` says how many volts each metal can have in every declared state at once, from the list of `laws` alone, and `survives` and `low-voltage` read it. What it cannot say is "not known", which does not arm.

It rests on one statement: everything but a source and a regulator only takes up power, so no single law carries more across a level, downward, than all that is put in above it. Along resistors the volts therefore rise by at most what is put in times the ohms. It is worked out by islands, with what parts use up as given currents, and by groups, with it as one more law that takes up power, and the nearer answer counts. A switch is never a way. A diode and a part that always takes some current keep a metal on one side only. A metal that a regulator holds can be lifted by what stands beside it. Nothing stands on such a metal: a source or a regulator whose minus or return is there makes its island "not known".

Proved in Lean, for any size (`specs/wiring/Bound.lean`): `crossing`, `most`, `most_kept`, `least`, `least_kept`, and `most_own`, `most_own_kept` and `sides_turned` for D916.

Proved with Kani: `bounds` has an answer. Each of its loops is over a list or a count fixed before it, so it ends by its form, and the harnesses show that no step reaches outside a list and that no side it gives is without end. They take the steps one at a time, on three nodes with one of each kind of law: the prover cannot follow the whole at once. That a longer list is more of the same steps was read.

Assumed, and not proved:

- **What always hangs on a regulator's rail takes up what leaks into the rail.** The model has it as the least draw of the regulator's module, brought to the rail by the regulator's way (`takes_at_rail`). It counts only where the module is fed in every declared state (`is_fed`): a way of resistors and forward diodes from the one source, with no switch, no driven pin and no knob on it, that keeps enough volts when everything takes its most. Until the fourth review it counted always. So a module behind an open switch passed, with a sensor that lifts its 3.3 V to 5 V. The Pico's least draw of 50 mA is an order of size until it is measured on the desk.
- **The controller runs and holds its program.** A board that has just started, waits for its firmware or holds no program drives nothing, and then nothing in the model holds the servo's signal. The bound says nothing of that state. The chip's pads pull down until they are driven; the model gets that once it is measured.
- A capacitor to the ground or to a source starts at that metal. A diode, and a part whose least draw is above nought, carry some current whenever their first end is higher.

Not proved: that `bounds` is the Lean statement. It was read. The example `wiring_rules` compares it in CI with exact solutions of small random circuits in their declared states: 12,000 circuits, 506,000 states and 3.0 million sides, none outside. In each state a module that is not fed has no draw. A run of 100,000 others had none outside either. The attack cannot see a metal that nothing holds, nor what happens between two states. The theorem is over fractions, and the code rounds.

### D916: A servo with a supply of its own is bounded from its supply's side

The first bound stopped at a source whose minus is not held. That is the usual bench: a servo on a battery whose minus a jumper joins to the board's ground, and the jumper has ohms. Now what hangs on the plus and what hangs on the minus are two sides, and the volts of one are counted from the source's volts up. Seen so, the source is a join and lifts nothing, and the bound holds as before (`source_is_a_join`, `most_own`).

It needs that nothing else leads from one side to the other. A resistor or a lamp across the supply makes both sides "not known", and so does a jumper that is missing. This errs to the careful side and refuses some good benches.

A capacitor right across the source may start empty, so the source then counts as anything from nought up. That this covers the way there was argued and not proved.

### D917: `logic-supply` follows whatever could carry a supply, and stops at the ground

A servo on the 3.3 V of a chip takes the board down. The rule goes from the servo's red wire through every resistor, lamp, diode either way, fuse, coil, knob, switch open or closed, and source, and fails at a pin that is a chip's supply. It does not go through a module or a chip: the Pico joins its own 5 V to its 3.3 V, and a servo on the 5 V is as it should be.

- **The way ends at the ground.** Otherwise a lamp on the 5 V and one on the 3.3 V join the two for this rule, and a good bench could not be armed.
- **A transistor may or may not carry it**, so what lies behind one is "not known".
- **A red wire on a pin that gives a signal fails too**, when nothing else feeds it. The charter did not have this.

Proved: a way is followed exactly (three parts, four sets with Kani, any size by `reached` in Lean), and the rule passes only when none leads to such a pin, for a servo and a board with anything between them.

### D918: What is only meant is not judged

A circuit of which only the meaning is written has nothing that could touch. The rules of safety then say "not known", not "failed" and not "passed". So they do for a servo that does not say which pin is which.

### D919: A signal is what comes through resistors

`driven`, `unarmed-held` and `one-ground` look through resistors, fuses, coils and knobs, as far as the next supply or ground. A servo's signal often has a resistor in line, and a pull is a resistor to a rail. `one-ground` asks for the ground of every board that signals to the actuator, or the circuit's where none does, and it asks what touches: a return through a resistor is no return.

`pin-current` needs the amperes of a solve, so it is answered beside the others (D928). It is no rule of safety.

## Circuits worked out at rest (ELC-W5)

Volts, amperes and watts while nothing changes, in every state that a circuit declares: `core/src/electronics/study.rs`, asked by `core/examples/circuits.rs`. The checklist asks it (ELC-W18, D990).

### D920: A law at rest is ohms, a difference of volts, or a current

`Stood` in `core/src/electronics/parts.rs` has these three words, and `Stood.parts` in `specs/physics/Electronics.lean` the same parts of the physical core. `stood_means` says what each means, and `specs/physics/tie.ts` compares the words. Ohms are two parts, so that nothing is divided and nought ohms are like any other: a closed switch is that. A source with ohms inside has one point more.

A part that uses current up takes it only while its supply is above its return. `draw_means` said "whatever the volts" and now says this too. Two words are left as they were: a pin's leak in `Reader`, and a regulator's own draw in `Regulator`.

A board that runs no program drives nothing. The pins that its channels name are then open.

### D921: Only `hand` gives a model to the solver, and only an answer that fits comes back

`steady.rs` gets parts of the physical core through `laws::hand`, whole or not at all, and knows nothing of circuits. It takes one unknown after the other out of the equations, over fractions. Its result is put back into every equation, and what does not hold to the last place is no answer. So the way to it needs no proof.

The example reads every part that is handed over back into ohms, volts and amperes and compares it with a fresh list of `laws`, so nothing is added, left out or turned round.

A regulator's input takes a sum that is no number of the computer. It is given as the two numbers next to it, so what stands on it is a range of one in the last place.

### D922: Every range at both ends, and nothing between

An island is solved with each range at its least and its most, in every state of its switches and driven pins: up to 8 metals, 12 ranges and 4096 states. `corners_are_all` proves that every volt, every ampere and every sum of them lies between, for an island of any size. The proof is shorter than the one the charter had in mind: move one number, and the new answer is a mix of the two at its ends.

Beyond a limit the result is "not clear" and names it. With too many states only the usual one is tried. Trying every pair of choices, as the charter wants there, is not built.

A question that reads two islands, as the volts across a servo do, matches their states by the ranges that both have. Together they are an island too, so the same theorem holds.

### D923: What a part takes and how a diode conducts are ranges, and it is checked that they may be

A diode that conducts is a drop between nought and its stated volts. What a part takes lies between its least and its most. Both are only so if the diode is not driven against its arrow or beyond its point, and if no part would pull its supply below its return. So each island is solved a second time with every part taking anything from nought up. When the checks hold there, `draws_in_full` says that each part takes what is stated. When one does not, the result is "not clear" and names the part.

A corner may still be no state that occurs: a leak that pulls a pin below ground, a drop without a current. Such corners count for a pass, which must hold for more than can occur, and never for a failure. Without this the leak of a pin that is driven low put it 0.4 mV under the bound of D915.

That an island with several diodes has an answer with every drop in its range is argued and not proved: the drops that the curves give for a choice of drops go on without a jump, so one choice gives itself. For one diode `one_diode` proves that no other answer is elsewhere.

### D924: A power is judged between what is met and what nothing is beyond

A product can be greater between two corners than at each. A power fails when a state breaks its limit, and passes when the limit is above all that could be. In between it is "not clear".

**The charter's own rule does not give the charter's result.** It takes the range of the volts times the range of the amperes. For 5 V behind 10 ohms into 5 to 20 ohms that is 1.11 W, so a limit of 0.7 W would be "not clear", and the charter asks for a pass. So a part with one law also has a second bound: no more goes in than the square of the open volts over four times the ohms behind them (`two_numbers`, `power_most`). That is 0.625 W, which is the truth here. 0.6 W is "not clear", 0.7 W passes and 0.5 W fails.

### D925: What stands on a regulator waits for what the regulator needs

A regulator needs its input, for a linear one its dropout, and to give no more than it can. A result stands on it when it reads a metal that the regulator holds or an island that feeds it, or stands on such a result. While a need is not surely met each of these is "not clear" and names the regulator. Its own needs are said plainly: "failed" where the input sags.

What a switching regulator takes is worked out from its least efficiency at its least input, so it is never too small.

A regulator whose return comes by a wire is worked out only while nothing outside its own board hangs on its output. Else it is "not clear" and says why. D901's open point stays open.

### D926: What nothing holds fails by name

An island that nothing holds in a state is not solved there, and what parts take from it is nought. A limit on it fails and says which pin is loose. A pin that drives has its states only while its board runs.

### D927: The count of states and of assumed numbers is part of every result

`beside` gives both, and `said` writes both. "In all" is said only where each state was tried and answered, and the ranges stand for what lies between. The assumed numbers are those of every law that the result stands on, of the regulators it needs and of the limit itself, each once.

### What the worked example says

The servo asks more than the USB port carries, and gets less than it is made for:

| Limit                          | What comes out                                   | Verdict                       |
| ------------------------------ | ------------------------------------------------ | ----------------------------- |
| The port gives at most 0.5 A   | 0.06 to 1.00 A                                   | Fails, in 8 of the 16 corners |
| The servo gets at least 4.8 V  | 4.128 to 5.235 V                                 | Fails, in 8 of the 16 corners |
| `VSYS` works with 1.8 to 5.5 V | 3.810 to 5.235 V                                 | Passes                        |
| `GP15` at the servo's input    | high 3.29 to 3.3 V against 2.4, low at most 4 mV | Passes                        |

Both failures rest on assumed numbers, seven in all. The table moved a little from the charter's, which had 4.116 V and 3.800 V: the library's wire is thicker, 0.0168 ohms and not 0.0265, and its diode drops 0.34 V and not 0.35. Seen from the servo the supply is 4.9125 V behind 0.284 ohms, where the charter has 4.912 V and 0.303.

The servo's pin leaks up to 0.1 mA, and by the charter's own rule that is a range too. So there are 32 states for the port and 64 for the servo. The table of 16 is the one without the leak.

### What is proved, and what is not

Proved in Lean, for any size: the theorems of `specs/electronics/Corners.lean`, `stood_means` and `draw_means`.

Proved with Kani on small whole numbers (`core/proofs/src/circuit_study.rs`):

- Each corner of up to 12 ranges is listed once, and each state of three things of up to three ways.
- An answer that is handed out makes every equation hold, whatever the solver found. Shown for three equations of two terms.
- The equation of a part is its law in the physical core, for each of the four shapes, and the efforts cancel.
- A product of ranges holds every product, and no limit passes on what could be beyond it.
- Nothing passes that nothing holds, that was not tried whole, or that stands on a regulator without its needs. "In every state" is said of nothing else, and the count of assumed numbers is never changed.

Compared by the example, in the build: the divider, the bridge and the diode with a resistor to the last place, the worked example with its formula in every state, and each volt with `bounds`.

Not proved:

- That `study.rs` asks for all that a result stands on. It was read. The example has a case for most reasons of "not clear", and none for a circle of regulators, laws that contradict each other, a return that comes by a wire and a number that is missing.
- That `dashu-ratio` adds and multiplies rightly.
- That a state has an answer, but by finding it.

Not worked out: transistors, more than 8 metals or 12 ranges (ELC-W19), a diode that blocks, a knob at any place but the one in the file, and whatever changes over time but for the two moments of D929.

## Amperes of pins, warmth, moments and faults (ELC-W20)

None of this is a rule of safety, and none arms a board or keeps it from being armed.

### D928: What a number cannot say is bounded, and a bound fails only what surely occurs

`pin-current` holds each pin, and all pins of a chip together, against what its file says that they carry. It asks the study at rest first. Where that has no answer, two bounds do, and neither needs a solve:

- **At the most** there flow the volts that a pin can have (D915), over the ohms of the way that leads from it. Diodes only take away from that (`carries_no_more`). The rule passes below it.
- **At the least** there flow the volts that the metal surely has, less what the diodes keep, over the same ohms (`carries_at_least`). The rule fails above it.

Between the two it is "not known", and so it is where a loaded pin has no number. A pin that nothing loads is not asked. So eight lamps behind 100 ohms on a Pico fail, a lamp behind 560 ohms passes, and the same lamps with 330 ohms are "not known": 71 mA at the most against 50.

The warmth of a part is its loss (D924) times the degrees that its file says a watt makes it warmer, over an air of 20 to 40 °C. It is "not clear" where the limit is between what is met and what nothing is beyond. A part whose file has both `tau:elec:part:thermalResistance` and `tau:elec:rating:temperature:max` brings the test by itself. No part in the library says both, so none of them has the row yet.

**The air is a fixed range.** No file and no study can say another yet. A part in a closed case is warmer than this says.

### D929: A moment is two states at rest, and a fault is a version

**Plugged in, and a motor that starts.** Between two states a capacitor is a source whose volts go slowly from the one to the other. So nothing is followed over time. `inrush` puts an empty source in the place of each capacitor and adds what every load may take (`greatest_at_first`). `sags_to` starts from the volts before, and lets them fall as fast as the greatest current takes them, and never below where the circuit settles (`stays_within`, `falls_no_further`). Without "seconds" the capacitors are empty in the end, and the answer is the one at rest.

These are "not clear", with the reason: a source that does not say its ohms, a coil on the way, capacitors that are not side by side, and a limit between the two ends of the bound. A capacitor that does not say its own ohms may keep nothing up, so it counts for the better end only.

The example `circuits` follows the same circuits with the solver of `electric/` and holds the answer against the bound. With one capacitor the bound is as wide as the chip's own amperes. With two of different ohms it may be wide, since they can fill each other.

**One thing wrong.** `"states": "single-faults"` takes each wire out, then each pin out of its hole, and joins each two neighbouring holes. Every one is a circuit of its own, and the same questions are asked of it. A fault that changes nothing that touches is no version. The worked example has 50: 3 wires, 9 pins and 38 pairs of holes. The charter counted 41, without the pins. A limit breaks when it breaks in any, and the answer says in how many, in how many it is not clear, and names the three worst.

An island that no fault touches is not solved again, because versions share answers by the name of what an island reads (D902). Five questions take 264 solves of the example as it is and 455 more for all its versions. If nothing were shared it would be 19,641. The example compares each with the version worked out alone.

It is asked for and never by itself: no test of the list needs it.

A servo that has lost its supply would still take its amperes, and no such state has an answer. Then the most that it could get (D915) says that its volts are too few. A limit that they have to be below stays "not clear".

**At rest a leg that only a capacitor leads to hangs in the air, and the rest has its volts without it.** Before this a capacitor with its minus out made everything around it "nothing holds".

### What is proved of this, and what is not

Proved in Lean, for any size: `specs/electronics/Moments.lean`.

Proved with Kani on small whole numbers:

- `proofs/src/pin_current.rs`: no pin passes that could carry more than its limit, and one fails only on what surely flows. A sum of pins hides nothing. A way goes on through ohms, one way through a diode, and ends at a load.
- `proofs/src/circuit_study.rs`: no part passes that could get too warm.
- `proofs/src/inrush.rs`: a capacitor keeps no less than what is left and never goes below its floor, no load is left out of a sum, and only capacitors between the same two metals count as side by side.
- `proofs/src/faults.rs`: no fault is passed over that changes what touches, a limit passes only where each version keeps it, "worse" is an order, and nothing passes without a number.

Not proved:

- That a real circuit in a moment is the one of the theorems. What the library does not say is not in it: capacitors inside a module, and how a regulator behaves while its input comes up. An inrush through one counts as the most that it can give, and where the file does not say that, it is "not clear".
- That a lamp keeps some volts at the least. Its file says only the most, so a lamp counts as anything from nought up, and `pin-current` is careful by that much.
- That `electronics/inrush.rs` and `electronics/faults.rs` ask the circuits that are meant. They were read, and the examples compare.
- Two faults at once, a wire that is out at one end and touches something else, and a part that is broken inside.

## The words of a circuit (ELC-W6)

Each word is parts of the physical core, and a theorem says what they mean without naming them: the volts between points, and what everything else takes out of a point (`Takes`). All of it is in `specs/physics/Electronics.lean`, for any ordered field and any model around the word.

| Word                       | Theorems                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Join, breadboard           | `join_means`, `join_takes_any`, `strips_mean`                                                                                                                 |
| Wire                       | `wire_means`                                                                                                                                                  |
| Source                     | `source_means`                                                                                                                                                |
| Regulator                  | `regulator_means`, `regulator_unfed`                                                                                                                          |
| What a part draws          | `draw_means`                                                                                                                                                  |
| Diode, forward             | `diode_between`                                                                                                                                               |
| Driven pin, pin that reads | `driven_means`, `driven_sound`, `reader_means`, `reader_exists`                                                                                               |
| Value, channel             | `value_means`, `value_jumps`, `channel_means`, `channel_says`                                                                                                 |
| Servo                      | `servo_means`, `servo_is_a_drive`, `servo_aims`, `servo_line`, `servo_takes`, `servo_pays`, `servo_keeps_its_volts`, `servo_alone_slows`, `servo_turned_back` |

`bench_holds` is a source, a wire and a stalled servo with numbers, solved, so the theorems are about something.

Not proved: what happens between moments. A theorem says that a servo at its greatest speed is not pushed further, not that it never gets there, which needs the real numbers. That the numbers of a part are true is not proved either. What the program writes at rest is the simpler set of parts of D920.

### D930: A servo's current stops at that of its drive's greatest torque

A load can turn a horn back against the pull. The horn then gets the pull and the line of torque together, up to twice the stall torque, and a current in step with that would pass the stall current (`servo_turned_back`). So the current is in step with the torque at the horn up to the greatest torque that the drive may give, and no further. While the servo does work or stands still that limit is never met. With it, a supply that can carry the drive's greatest torque keeps the servo its least volts in every motion.

### D931: A servo's drive is an effort that follows a signal

The target of a `Drive` is a number, and a servo's follows the width of a wave. So the servo's pull is one `gives` made of the width, the place and the speed. `servo_is_a_drive` proves that it is at each moment what a `Drive` with that target pushes with, so a solver may be given its own form of a drive.

A pin that is low or high all the time sends no wave, and a wave outside the periods that the servo follows is none to it. Without a wave the drive does not pull. The line of torque stays, as what turning it by hand is like.

### D932: A regulator does not give back what is pushed into its output

Its input takes what its output gives, and never less than its own draw. If a current that is pushed into the output counted at the input, a regulator could give more power than it takes. The theorem of power needs its input at or above its least, and for a linear one above its output by its dropout. Without that check it gives power that nobody pays for (`regulator_unfed`).

### D933: A driven pin is two resistances, of which one is there

When high, the resistance lies between the pin and the pin of its domain, and when low between the pin and its part's return, as `Drives` in `core/src/protocol/circuit.rs` has it. Nothing is set, so the pin brings no power in: its rail pays for what it gives (`driven_sound`). That a pin gives its stated high or low within its limit is a check of its numbers: the drop at the limit has to leave the one and stay under the other.

### D934: A value goes at the rate that brings it to where the board has it

A value that may not jump is a coordinate. Its rate is what would bring it to what is wanted in one tick, held within what is stated, so one tick on it is exactly where `tick` of `core/link` puts it, but for the rounding to millionths. One that may jump is the signal itself, and no coordinate.

## A program moves a servo (ELC-W7)

In a trial each board runs its program by the same table and the same ticks as the real one, and its servos turn their joints: `core/src/electronics/driven.rs` says with what, `core/src/trial_host/boards.rs` puts it into the trial, and `core/examples/electronics_trial.rs` tries the worked example in every way that is written here. The slider of the bench moves the trial and a linked board alike.

### D935: A servo gets the part of its torque that its supply carries

The supply is worked out once, when the trial is built, as `servo_keeps_its_volts` (`specs/physics/Electronics.lean`) wants it: the volts between the servo's two pins while it takes nothing, and the ohms behind them. The current that leaves the servo its least volts, less its idle current, is the part of its torque that it may give. That is the greatest torque of its drive, and nothing changes it while the trial runs. The drive in the file has no supply, so the trial never uses its greatest torque, only how stiff and how damped it is.

Each range is at the value that is stated, and the loads that have none are at the end that is worst for the servo. The words say so: "Tried with Host at 5 V and Pico taking its most". For the example that is 4.91 V behind 0.284 ohms, so 0.106 of 0.176 N m.

### D936: A servo that does not pull says why, and the first reason is the wire

It pulls only when its joint can turn, something holds both ends of its supply, nothing about that supply is in doubt, one pin of a program sends it a wave that it follows, and the tests of its high and of its low have both passed. "Not known" is no pass. Without these its drive is not there and its line of torque is, so a hand feels the gears and nothing else.

A wire that is out breaks more than one of them. The supply is asked for first, then the return, then the signal, so the reason names the wire. A circuit that cannot be read at all is not tried: nobody would know which joints its servos turn, and those would pull without a supply.

### D937: The target is told between two stretches of the solver

The drive's target is the wave's width, and that changes only with a tick, every 20 ms. So the solver goes on to the next tick, the program has it, and the solver goes on. Nothing is called at each of its steps. A trial without a program goes on as before, in whole frames.

A trial moves nothing real, so in it every board may move. A slider is found by the name of its value: two copies of a circuit in one scene both follow it.

### D938: "The supply held Servo back" is said once it has

It is said when the drive has pushed with all that the supply carries and the servo has more, and it stays until the trial ends. The push is looked at when a frame or a tick ends, so one that comes and goes between two looks is not seen.

### D939: The solver keeps its step of half a millisecond

The drive is stiff: all its torque at two degrees, on a horn of a gram. So the step was tried before any band was set, with the pointer sent from 0 to 120 degrees at once. From 10 microseconds to 2 ms of step it swings past the end at none, and stands at the same place in the end. On the way, half a millisecond is 0.06 degrees from the finest, and 2 ms are 0.24. Most of that is a step that a frame leaves for the next.

The bands follow from the numbers of the files:

| What is tried                              | What it has to be                           | Where the pointer stands        |
| ------------------------------------------ | ------------------------------------------- | ------------------------------- |
| Sent to 180 by the program, at 1.5 s       | 175 to 181                                  | 180.0                           |
| Orange, red or brown out                   | 0, and the wire's pin named                 | 0.0, and it is                  |
| The port at 4.4 V                          | 0, and "The supply held it back"            | 0.0, and it says so             |
| The program jumps to 180, 0.2 s after that | 67.5 to 77.5: 0.2 s at 362 degrees a second | 71.2, so "there in 0.2 s" fails |
| The same with 5 V of the servo's own       | 115 to 125: 0.2 s at 600 degrees a second   | 117.8                           |

The charter has 68 for the fourth. It reckoned with 0.303 ohms, and the library's parts have 0.284. The program has its tick 3 ms after the slider moves, which is most of what the last two are short.

### Proved

With Kani (`core/proofs/src/driven.rs`), the function that gives the number (ELC-I18), over small whole numbers that stand for the app's fractions:

- The part is above nought and at most the whole, and leaves the servo its least volts. No greater part does.
- There is none where the open volts are below the least, or carry no more than the idle current.
- A servo pulls exactly when all of D936 holds and there is such a part, and the reason that is named is true.
- A program is followed only when each wave that it can send is one that the servo follows. A width goes to a place between the two ends, and a longer one never to a nearer place.
- "Held back" is said exactly when the push is all that is carried and that is less than the servo has.
- A stretch takes as much from the frame as from the wait for the tick and ends one of the two, so no tick is left out.
- A slider that moves wakes a trial that rests, and does nothing to one that is not running (`core/proofs/src/trial.rs`).

Nine mistakes were put in, such as the idle current left out, a failed low that passes, two pins that send, a period not asked for, and Kani found each.

### Not proved

- The solver itself, and that `boards.rs` and `driven.rs` hand over what the rules answer. They were read, and the example is what holds them.
- The step to the solver's numbers. The torque is rounded down from its fraction, and the current that goes with it is not worked out again.
- A port has a greatest current, and this does not cut the torque at it. The example's servo at its number and the Pico at its most take more than the port's 0.5 A. The study at rest says that they do (ELC-W5).
- One state is tried, not all. With the port at its weakest the example's servo does not pull at all, which the study at rest says too.
- The capacitor beside the servo is left out: it would carry the first moment of a start.
- What Swift does: that the slider and the sentence reach the trial and the person. It was not built here.

## The link (ELC-W8)

Both sides are in `core/link`, without a standard library: `App` for the app and `Board` for the firmware. Each asks one pure rule, `app::step` and `board::step`, and those are what the proofs and the model are about. The model of the two together is [`specs/bench`](../../specs/bench/README.md), and the proofs are in `core/proofs/src/bench_link.rs`.

### D940: A frame counts once, answers the tick of now, and a stop always wins

A frame has its session, a counter and a proof (HMAC with SHA-256, 16 bytes), in at most 53 bytes. The board takes a counter only when it is above every one before it, as a plain number. An "arm" or a "beat" must also name the board's newest tick, so frames that piled up while the radio was away are worth nothing. A "stop" of the session is taken whenever it comes.

The app sends "arm" and "beat" only as the answer to a tick that it has just heard, one "arm" for each tap. So an app that is put away says nothing and the board stops. When the "arm" comes too late for its tick, the word is over and the person taps again: a second "arm" for one tap could move a board after a stop.

A lease is three ticks of 100 ms. The model shows more than the charter asked for: the board stops at the fourth tick after the word is gone, not at the seventh.

Proved with Kani, from every state: only an "arm" of this session arms, from idle, for the program that the board holds; a frame counts once; a stop wins over every "arm" before it; four ticks without an "arm" or a "beat" stop the board whatever else comes; for frames of up to 54 bytes, nothing changes on either side without the right proof. With TLC: the properties and bounds in `specs/bench`.

### D941: The app moves a board only for the program that the board says it holds

The board names the sum of its program in every tick. The app takes the person's tap, and goes on, only while that is the sum of the open circuit's program and the kind of board is the open circuit's. Without that the person could edit the circuit, allow the edited one, and keep the board moving by the old one (`mistake-not-told`). When the word goes, the app says "stop", and says it again at each tick for as long as the board is not idle.

What `protocol/bench.rs` adds are the conditions that only the app knows: the rules of safety and the confirmed bench.

### D942: A session's number never comes back, and strangers use none up

The number lies in two sectors of flash, each copy with its opposite beside it. Flash that is cut while it is written or erased has ones where noughts belong, never the other way about, so a copy that is cut does not fit its opposite. The board writes over the older copy or the spoilt one.

The charter raises the number at every new link. Here a link is new when the holder of the key has answered. A stranger who connects a thousand times uses one number and wears out no flash.

Proved with Kani: whatever the sectors held and whatever write is cut, the number does not go back. Assumed: flash that is cut behaves as said.

### D943: A program comes whole or not at all

A piece says where it goes, in the field that otherwise names a tick. The piece at nought begins anew, and a gap throws all away. The last frame gives the length and the sum. So the worked example's 112 bytes are six frames, not five. The board then reads the table, looks at it and asks whether its chip can do it, and tells why it refused one in every tick (`Refused`). The app sends it again when a piece was lost, and not when the table itself is the reason.

`table::look_at` refuses by name what the evaluator could not keep: a least above a most, a start outside them, a number beyond the bound, a speed too small to show in one tick, steps that are no formula, a channel without a value or on a pin that another has. `board::fits` keeps the pins of the Pico's radio free, and refuses two waves that its chip would make one.

### D944: One tick of a table is 20 ms, and a value stands still while nothing moves

`table::tick` is 20 ms long and takes no length, so the board's loop and a trial in the app cannot differ. `table::begin` gives the numbers before the first: the starts, with each formula that may jump worked out from them.

A board that is not armed leaves its values where they are. When it is allowed again it goes on from there, at the speed that the program states, and does not jump to where the slider is by then.

Proved with Kani: for every table that passes the look, a value stays inside its least and most and goes no faster than stated, whatever frames ask; every formula of up to 16 steps stays inside the bound, reaches outside nothing, and gives nothing only when it divides by nought. The worked example has its 112 bytes, 1,450 microseconds at 90 degrees, and never more than 2,400. One multiplication and one division are proved for all numbers; a whole formula is proved with them taken as that proof leaves them.

### D945: The firmware's file ends with the key

`uf2::Flash` cuts the image into blocks and puts the board's key in the last. A copy that was cut short has no key and the board speaks to nobody. The image ends below the last three sectors, which are the key's and those of the session's number. No block touches those of the number, so installing the same file again does not take it back.

Proved with Kani: for images of every size, each block has its own place inside the flash; for images of up to 300 bytes, each block holds its page of the image and the key's page holds the key.

### D946: What both sides call the link by

The Bluetooth service is `e5f40ef9-e275-4092-aa82-cda5b0311409`. The app writes to `8e13f5ad-9e62-41c3-ae72-4c03db40829b` and hears from `ceb8bf3f-5d41-4ea8-a15e-92d56d32aa44`. They are random, and not those of the first trial firmware, which has another interface. A Pico W is board kind 1. All are constants of `board.rs`.

### Not proved

- That HMAC and SHA-256 are what they should be, or cannot be forged. The proofs put in a function that may answer anything. The crate's HMAC was compared once with Python's, over an offer, an answer to it, a tick and the key of a session.
- A whole table there and back in general. Each step, value and channel is proved for all its numbers, and the worked example as a whole.
- Pieces of a program are proved with room for 60 bytes in place of 1,492.
- That the firmware calls `Board::step` every 20 ms, and puts on the pins what `Board::pin` says. That is ELC-W9's.
- That a tick of 100 ms is long enough. ELC-W9 measures the way there and back, and the tick is set by it.

## The firmware of the Pico W (ELC-W9)

It is [`firmware/pico-w`](../../firmware/pico-w/README.md): Rust on Embassy, with the board's side of the link from `core/link`. It decides nothing about moving. It has run on an emulated RP2040 against the app's side of the same crate, over an emulated radio, and **not on a real board**.

### D950: One loop owns the board and its pins, above the radio's work

`Board` lives in one task in an interrupt that the radio's work cannot hold up. The Bluetooth side sends it what happened, in order, and gets packets back. The loop calls `Board::step` every 20 ms, asks for the step before it looks at a frame, and puts `Board::pin` on the pins after each step, frame and lost link. Steps that were missed are not made up for, since a value would then go faster than it may.

It feeds the watchdog after each step. When the loop hangs the chip starts anew within 200 ms, with every pin an input. The same happens when the radio's chip has not answered for 10 seconds, so a board does not stay out of reach until somebody pulls the plug.

### D951: A wave that is stopped ends its pulse

A pin that is to be low after a wave gets a wave of nought, which the chip takes up where the present one ends. So the servo never gets a piece of a pulse, which it would read as an angle and jump to. The pin is quiet at most one wave later than the board: 20 ms for a servo, 65.5 ms for the longest that a program can ask for. A pin that is to be high or open changes at once.

### D952: A board takes a number only when it could be found

The number is written once the radio is up and nobody is connected. A radio that does not start then uses up no number and wears out no flash, however often the chip starts anew. After three failed writes the board stays silent until it is plugged in again.

A board without a whole key is not found at all. `Board::wants_number` is false for it too, so the firmware asks for the key as well.

### D953: Whoever does not link makes room

A board has one link at a time, so a forgotten connection would keep its owner out. After 10 seconds without the holder of the key it ends the link, and also when the other side stops listening. Once somebody listens it asks for a connection every 15 ms, because an answer has to come before the next tick.

It is found by its service, under the name of the board and nobody's. Its address is the radio's with the link's version at the top, because an iPad remembers what an address offers.

### D954: The image is the same bytes in every folder, whole sectors long, and not in git

CI builds it in two folders, compares, and says its size and sum. The image is not in git (D963). The files of the radio are fetched by commit and sum.

The key's page stands apart from the image, and the chip's boot ROM writes a file with a gap wrongly unless every sector before the last is whole (RP2040-E14). So the image is filled to a whole sector when it is cut out. `uf2::Flash` does not ask for that yet, and its proof does not hold it.

### Not proved

- That the loop does what D950 says. It was read, and run in the emulator: the README has the list.
- Everything about a real board: the radio, its Bluetooth firmware 0065 under Embassy's driver, what an iPad grants, the copy of the file, the time from a write to its answer, what the servo takes.
- That the pins follow `Board::pin` in every case. `src/pins.rs` was read against the datasheet, and seen in the emulator for waves and low, not for high and open.

## The bench in the app (ELC-W10)

The rule is `core/src/protocol/bench.rs`, proved in `core/proofs/src/bench.rs` together with the app's side of the link. `core/src/electronics/bench.rs` gives it what the open circuit and the board say, and does what it answers. The app in `App/Bench/` carries bytes, keeps keys and draws. It has not been compiled on a Mac, and **nothing here has run with a real board**.

### D955: The person's word is for one link, and goes with what it needs

"Let it move" is the person's word for this link (ELC-I14). It counts only while `circuit::may_move` holds: the four rules of safety pass, it is wired as meant (D965), the board is of the right kind, it holds this program, and the bench was confirmed. That is asked again on whatever the board says, on every edit and before every beat. When one of them no longer holds, the word is taken back before the next beat goes. A new link begins without it.

"Not known" counts as no. The panel says so in words of its own, since it is not the same as a rule that is broken.

### D956: A tap works the rules out anew

When the switch is tapped, the core works out the four rules, whether it is wired as meant, and the list of what is plugged where from the circuit as it was last read, and drops what it knew before. No result that was kept can arm a board.

### D957: The board has to have named the program itself

`survives` speaks of a controller that runs and holds its program. So a board may move only when it said over the link that it holds a program with this very sum. That the app has sent it is not enough. The link's own rule asks the same a second time.

### D958: The confirmed list is the one that is joined now

"The bench is like this" keeps the list as `Joined` has it at that moment. When an edit plugs anything elsewhere, it has to be confirmed again. When an edit leaves everything plugged as it was, the confirmation stays and only the word goes. It is not written down: the next time the project is open, the person looks at the bench again.

### D959: An edit ends the word, the slider does not

Every change of the project ends the word at once, before the circuit is read again, also one that has nothing to do with the circuit. To tell the two apart would be one more thing that can be wrong. The slider is no change of the project. It asks the board for a place, and the board goes there no faster than its program states.

### D960: "Stop" is always in reach, and what covers it stops the board

"Stop" is as wide as the panel, and stands above the bar when another panel is open. It stays until the board says that it stands still. Above the bar it is the second exception in `DESIGN.md`.

What covers the whole project, such as the settings or the sheet that installs, stops the board. So does the app when it leaves the screen, and on a Mac when another app comes to the front. There is no Bluetooth in the background. When the word to stop does not arrive, the board stops by itself at the fourth tick of 100 ms without a beat (D940).

### D961: The key is kept before the file is anywhere

The app takes 32 random bytes from the system for each board, puts them in the Keychain of this device, and only then writes the file. A file that nobody copied keeps its key for the next try. The keys of the last 16 boards are kept. The file is deleted when the sheet closes.

### D962: What the system says of the copy is not believed

The drive goes away as soon as the last block is on it, which can look like a copy that failed. So the sheet says "installed" for one reason only: a board spoke with the key of this very file. After 30 seconds without that it says that the board did not start, and what to do.

### D963: The firmware is in every build, and not in git

The image holds the firmware of the radio's chip. Tau decided on 2027-01-01 that it may be passed on for now, and may change that (ELC-Q8). The terms of its Bluetooth part are still not written down anywhere we found. So it is in every build, TestFlight's too, and not in git, whose public history could not be changed later.

A job on Linux builds it once for each image and the Macs fetch it, because nobody has compared what a Mac would build. `firmware/pico-w/image.sha256` is its sum: `scripts/firmware.sh` compares, `scripts/whole.sh` looks into the finished app, and the app compares before it writes a file. The list of licences in the app names everything in it. A build of one's own without the image says that this build has no file for a board, and all else works.

### D964: The bench reads the circuit that the app has open

`Engine.bench` takes the circuit from the same stage as the drawing, with the parts that come with the app and with every value that the person changed. So a changed value counts: the rules are held against it, and the board gets the program that it makes.

A value that could not be set, or a file that is not there, leaves another circuit than the one the person has. Then none is read, the panel says why, and nothing can be armed.

### D965: What is not wired as meant does not move

Put the servo's orange wire in the 5 V, and all four rules of safety pass: 5 V harm nothing there. But the servo then hears no program, and the file says that this is not the circuit. So where a circuit has nets, a board may move only when what is built is what they say. The person's look at the list is no longer all that stands between such a wire and "Let it move".

Nets without a word on what is plugged where are "not known", which is no pass. A pin that no net names is meant to touch nothing, so a circuit that names some of its nets has to name all that it uses.

Where there are no nets at all, this asks nothing, and the four rules and the confirmed list decide. As it is, that arms no board either: volts are counted from a net, and without one the rules of safety are "not known".

### Proved

With Kani, from any desk, any state of the link and any event, so for every run of them:

- The app asks a board to move only when `may_move` holds, and the word begins with nothing but a tap that finds it so.
- A tap gives the same answer whatever was kept from before. A rule that is not known never passes.
- With no sum from the board, or another one, nothing moves.
- Where nets say what is meant, nothing moves unless what is built is the same, also when all four rules pass. Without nets the rest decides.
- An edit ends the word. The slider does not. "Stop" ends it whatever else is true.
- Only the list that is shown can be confirmed.
- The switch is offered exactly when a tap would count, and "Stop" stands wherever the word does or the board is still armed.
- "Installed" comes only from a board that spoke with the key of a file that was handed out. The wait for it ends.
- A new key goes first, and the others keep their order.

One mistake was put in for each condition and one for "Stop", and Kani found each: an edit that leaves the word, a tap that uses the kept result, a board without a sum, a list that is not the one shown, wires that are not as meant, a "Stop" that does nothing.

### Not proved

- That `electronics/bench.rs` does what the rule answers. It was read, and `core/examples/electronics_link.rs` plays it against the board's side of the link.
- What Swift does by itself: that every way of covering the project is in `isProjectCovered`, that the beats come often enough, that the system tells the app in time that it leaves the screen.
- Everything about the system and a board: whether the picker shows the drive `RPI-RP2` and writes to it, how large a packet the radio grants, whether a write is answered in time for the next tick.

## The assistant's tools for circuits (ELC-W11)

### D966: The core chooses the hole and writes the wire, and the file is read again before it counts

`connect_pins` takes the texts of a project, the path of its start file and two pins as a person says them, such as `Pico GP15` and `Servo SIG`. It gives back the start file with one jumper more or less, or one sentence that says why not. A finger that goes from pin to pin is to call the same function.

- A pin that sits in the breadboard gets a hole of its metal that is free and under no part, the nearest to the other end (D903). That may be the strip of another of the Pico's ground pins, since these are one metal inside it. The answer names the hole. A pin that touches no hole takes the end itself. A hole that is named is that hole or a refusal.
- A name that fits two places which are not one metal is refused, with the places. `Pico GND` is all its grounds and is clear.
- The wire's colour and name follow from the pins that are on its two metals: red for power, brown for ground, orange for a signal.
- The nets are left alone. The answer says what is not as they mean and which rules have not passed.

The text is changed where the wire goes and nowhere else, because USD's own writer drops comments and lays the file out anew. `core/src/usd/text.rs` only looks for the braces. What keeps this right is what comes after: the new text goes through the reader of every circuit, and unless it is the old circuit but for that one wire, nothing is handed out.

A wire that is written in another file than the start file is refused. A value that the person set on a slider and that no file has is not read.

### D967: The ground net may have the minus of two sources

A servo on a supply of its own, with the grounds joined by a jumper, was said to be "not known" for `survives`. That is no longer so since D916. What stopped such a bench was the reader. It refused a ground net with the minus of two sources on two metals, and a jumper always makes two, since it has ohms.

Volts can be counted from any one metal. So the reader takes a minus of the net that is on the ground of a board which runs a program, or else the first. No rule of wiring changed. Two grounds that nothing joins now can be read, and are told as not as meant, which arms nothing.

`electronics/supply-5v.usda` is that supply. No product is chosen, so each of its numbers is assumed. It gives 4.9 to 5.1 V behind 0.05 ohms, and a servo that stalls on it gets 4.83 V, of the 4.8 V that it needs. **A supply that may sag by 5 percent, as many labels allow, would fail that test**, so the one that is bought has to be measured.

### What is proved, and what is not

Proved with Kani (`core/proofs/src/wiring.rs`, `core/proofs/src/electronics_usd.rs`):

- An end goes to the metal of its pin, where nothing is and nothing lies over, and to the pin itself only when that is a named hole or loose. No free place is nearer. It is refused exactly when there is none, with the true reason. For four pins of two parts and one join.
- A name means a pin only when all that fit best are one metal. For three that fit.
- A wire is between two pins exactly when its ends are on their metals. For four pins.
- The ground is a minus of its net, one on a board's ground where there is one. For a net of up to four pins.

Held by the example `electronics_connect`: each wire of the worked example out and in again gives the same nets, rules and tests, and no comment is lost. The refusals. The servo on its own supply, where the two tests that failed on the port pass.

Not proved: how a person's words are held against names, and that a part which is wider than its pins covers more holes than those between them. The model has no outline of a part for that.

## The assistant at the bench (ELC-W11)

### D968: The assistant tries a program in a trial, and on the desk it may only set and stop

`try_model` has a fourth kind, `drive`. It lets the circuit's program run, sends one of its values to a number over some seconds, and says what came of it: which servos turned, where each stands and was sent, how long it took, and what the supply gave. "It arrives" is said only when every servo that the value turns was seen within 2 degrees of its place and still, and within 10 seconds. One that nothing feeds, or that no program reaches, is said by name.

The tool `bench` does what the panel does, through the same link:

| Word      | What it does                                                                                        |
| --------- | --------------------------------------------------------------------------------------------------- |
| `status`  | Says how the board, its firmware, the wiring and the confirmed list stand, and what is needed first |
| `set`     | Moves a value as its slider does, only while the person lets the board move. Else it is refused     |
| `stop`    | Stops the board. Nothing refuses it                                                                 |
| `install` | Opens the sheet, when the person asks. The person does the rest                                     |

There is no word that lets a board move, confirms the list or finishes an install, and the core has none either: `assistant` in `core/src/protocol/bench.rs` knows a value and "stop". Whether a value may go is worked out from all that `may_move` asks at that moment, not from what the panel shows.

A value that is set goes no faster than the program states. The board does not say where a servo stands, so the result tells the assistant to ask the person what they see.

### D969: What a circuit costs is paid where there is one

`look_up_part` is always offered, with a short summary. `connect_pins`, `bench` and the guide `electronics` of the content pack come with the first file of the project that has a circuit. Tools and guide stand before the conversation, so what the provider kept of a request is lost once at that moment, and not again.

Whoever begins a circuit needs the guide before there is one. So it comes with the first answer of `look_up_part` in a turn, as long as the project has no circuit.

The guide has a whole circuit in it: a servo on a Pico with a supply of its own. `electronics_trial` takes it out of the pack as it is, makes the four wires that the guide names with `connect_pins`, and asks that it is wired as meant, that every rule passes, and that its program brings the servo to 180 degrees.

An app from before reads the same pack. It asks for guides by the names of its own tools, so it never meets this one. The solo assistant now gets the guides of the tools that it has; before, it got those of all tools.

### Proved, for the assistant

With Kani (`core/proofs/src/{attempt,bench,agents,routing}.rs`):

- "Arrives" is said only after a frame in which all were at their place and still, and with the time since the value began to move. An attempt ends whatever is seen.
- Whatever the assistant asks, no word begins by it, no list is confirmed and no condition counts as met that was not. A value goes only where a board may move. "Stop" always ends the word.
- Only the one that talks with the person has `bench`, and only who may change the model has `connect_pins`.
- The bench is shown only where the project has a circuit.

One mistake was put in, a value that is always let through, and Kani found it.

### Not proved, for the assistant

- What Swift does: that a tool is offered where there is a circuit, and that the sheet opens over the panel. It was read and not compiled on the machine where it was written.
- That a model does as the guide says. No real turn was run.

## Circuits as scripts (ELC-W12)

### D970: A circuit may be written in tscircuit's words, and the script host may run it

The owner decided both on 2027-01-01: the words of tscircuit come first (ELC-Q1), and the host that runs scripts of models may run those of circuits too (ELC-Q7). So the ruling in D24 is wider, and not gone: `core/replicad` is still the only place where a script runs, in Apple's own JavaScriptCore.

A `.tsx` file is a kind of model file like the others. It opens alone, or an assembly references it. `core/replicad/js/circuit` has the words, `react/jsx-dev-runtime` and the import `tscircuit`, in less than two hundred lines of our own. It runs no code of tscircuit: a word only writes down its name, its properties, what is in it and its line. The engine, the router, the pictures and the import of parts from the web are left out. A script gets no file, no clock, no chance and no network, and it has an end.

A circuit needs no OpenCascade. The feature `scripts` of the core has only the host, `replicad` adds the solids. So `KERNELS= scripts/build-core.sh` gives an app that reads circuits, and the question about OpenCascade's licence does not hold them up. No new dependency came in.

### D971: A script becomes the same USD that a person could have written

The script's tree becomes a layer of USD (`core/src/tscircuit/write.rs`), and from there everything is as it was: one reader, one model, one set of rules, studies, tests and the bench. Nothing behind the reader knows that there was a script. A part is a prim with the name that the script gives it, a `<subcircuit>` is a prim with its parts, and a net is a prim in `Nets`. So names come from content: a comment, another order, a moved part or a larger board run no test again, and another capacitor runs one.

**This is otherwise than the charter of electronics says.** There a script's parts do not stand on the stage, and a net names them by text alone (ELC-D29 and the third principle). Here they do stand there, because then an assembly can put a program on a scripted Pico, a pointer on a scripted servo and a net on a scripted pin, with the words that USD has for it, and a second reader is not needed. The text works too: a net that names “B/R1.pin2” of the script's prim gets that pin. A name that no part below the prim has is refused now. Where nothing was read below it, it is kept as what only a script knows, as before.

A library part is a `<chip>` or a `<connector>` whose `manufacturerPartNumber` is the model that the library has. Its file comes with its pins, numbers and look. Where the script calls a pin by a number that is another pin in the library, it is refused.

What a script has no words for stays in the assembly: a program, and what moves. `content/examples/servo-on-a-board` is the worked example in this way. It has the parts and the nets of `servo-on-a-pico`.

### D972: Every word is read, told or refused, by name and with its line

- **Read**: `board`, `group`, `subcircuit`, `net`, `netlabel`, `trace`, `footprint` and the parts resistor, capacitor, inductor, diode, led, transistor, mosfet, switch, pushbutton, potentiometer, crystal, fuse, battery, voltagesource, chip, connector, pinheader, jumper and testpoint.
- **Read, and without effect**: what only draws, such as silkscreen and the places in a schematic. The model says so.
- **Refused**: a word that Rev0 cannot model yet, a word or a property that tscircuit does not have, a property that would change the circuit and is not read, a function where a value belongs, a pin that is not there, and what nothing here can work out, such as a source of waves, a Zener diode or a button whose legs nobody tells apart.

Each refusal names its file and line. A script that throws does too. Nothing is passed over. That a misspelt property is found needs the list of all that tscircuit knows, and that list (`table.rs`) is made from its types, under its MIT licence, which is in `core/licences`.

A net is for what the script says with `isGroundNet` and `isPowerNet`, or what its pins say, and never for what its name looks like. Where two of them differ, it is refused.

### D973: A board is built as it is meant

A `<board>` says what is joined and is also the thing that is built. So it gets a pad for each pin in a net, copper joins the pads of one net and no others, and each pin sits in its pad. With that the rules and the bench work on it as on a breadboard. Nothing says where the copper runs, so its ohms are not counted and a study of a thin trace is not possible. A `<group>` says only what is meant, and the assembly says how it is built.

Parts stand where `pcbX` and `pcbY` put them. Rev0 places none by itself. The pads are at about the right place for a picture, and it is not a file for making a board.

What a script cannot say is assumed, marked and counted like every other assumed number: the volts of a diode and of a lamp by its colour, the ohms of a fuse and of a coil.

### D974: tscircuit is the measure, and its own tests are the cases

`core/examples/tscircuit.rs` takes each piece of JSX in tscircuit's tests that stands alone, 1291 of them at its core's da6ca1e, and compares parts, values, pins and nets with what tscircuit says of it. tscircuit's source is fetched for that. Here are only the place and a sum of each answer.

| Pieces                                                                      | Count |
| --------------------------------------------------------------------------- | ----- |
| The same circuit                                                            | 825   |
| Refused by both, or tscircuit finds something wrong in them                 | 69    |
| Otherwise, each with its reason in the example                              | 6     |
| Have a word or a property that is not read yet, and are refused by its name | 358   |
| Refused for another reason, such as a footprint that is not known           | 33    |

In the six, tscircuit counts one pin twice, adds pins that have no pad, loses a part over how its symbol is drawn, or takes an answer from its store. Rev0 could be made to do the same, and it would be wrong.

Each piece that is read goes on through the app's own reader and comes out as the same circuit: 805. The other 26 say too little to be worked out, and each is refused with its reason. `core/examples/tscircuit/pieces.txt` has every one of these numbers with what is behind it.

Proved with Kani (`core/proofs/src/circuit_script.rs`):

- Every letter becomes one that USD takes in a name, and one that it takes stays as it is.
- What a net is for, for up to five words in any order.
- Volts are counted from a net with the minus of a source, and one that is said to be the ground goes first (five nets).
- There is a pad for each pin in a net and for no other (four pins), and copper joins all of a net and nothing else (eight pads).
- A button closes between its two sides, and one that has not exactly two is refused (six legs).

Not proved: the reader of the words, of footprints, of units and of selectors. It is compared, as above. That no two names in a script become one in USD is checked when it is read, and refused.

Not done, and refused by name or said here:

- `port`, `symbol`, `bypassFor`, a group's own `connections`, the placing of parts by `flex`, `grid` and `pack`, and the words that `pieces.txt` lists.
- Parts of the warehouse that are circuits in `.tsx`. A package takes the files that it took before.
- `connect_pins` does not write into a script. It says so.

Not run: the app. The core was built and run on Linux, where WebKitGTK's JavaScriptCore stands for Apple's. Three texts of a tool in `App/Agent/AgentTools.swift` name the new ending and were not compiled, and no turn of the assistant was run with its new guide.

## The tests of a circuit (ELC-W18)

A circuit's tests are rows of the same list as those of a printed part (D546 to D574 in [verification.md](verification.md)): kept in the project's record under the name of what they read, stored in USD, and shown over the model. `core/src/verify/circuit.rs` makes and runs them, and `core/examples/circuit_tests.rs` prints the worked example's list and holds it against `circuit_tests.txt` in the build.

### D990: A circuit asks for its own tests

Nobody writes these down. They follow from the parts:

| Test                                  | One for each                                                           |
| ------------------------------------- | ---------------------------------------------------------------------- |
| Host gives at most 0.5 A              | Source with a limit, and what a regulator can give or spare            |
| Servo gets 4.8 to 6 V                 | Actuator and regulator that says which volts it works with             |
| R1 stays below 155 °C                 | Part that says its warmth for a watt and its greatest temperature      |
| orange of Servo can read GP15 of Pico | Channel of the program and the input that it is meant for              |
| It is wired as meant                  | Circuit with nets (D902)                                               |
| It keeps the rules of wiring          | Circuit. The 13 rules are one row, which names each that does not pass |
| Its circuit can be tested             | File that cannot be read as a circuit, and it fails with the reason    |

A row follows from what is meant, not from what touches. So a wire that is taken out does not take its test out of the list, but makes it fail.

The tests that the app makes for safety (`protocol/bench.rs`) read nothing of this. A board is armed by the four rules worked out anew at the tap (D955).

### D991: A test's name is what its answer is worked out from, without its limit

| Test              | Read                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| Wired as meant    | The nets of what is built, the nets that are meant, and the names of parts and pins                           |
| Rules of wiring   | All that a rule could read: every part with its numbers, the nets, the channels                               |
| Volts and amperes | The laws of the islands that the answer stands on, those of the regulators that hold or feed them, the states |

A limit is held against the kept numbers whenever the list is made, as a study's is, so a new limit runs nothing. Where the parts lie on the table is in no name, and neither is which hole of a strip a wire is in.

What an answer reads is found before anything is solved. A run that then reads more than its name says gives no answer and keeps none.

What runs in the worked example after an edit, out of 7:

| Edit                                                      | Runs                        |
| --------------------------------------------------------- | --------------------------- |
| A wire to another hole of its strip, the servo moved      | 0                           |
| Another limit for the port or for the servo               | 0                           |
| A larger capacitor, a resistor in empty rows              | 1, the rules                |
| The port gives fewer volts                                | 6, all but "wired as meant" |
| The orange, the red or the brown wire out, or a wrong pin | 7                           |
| Any of them taken back                                    | 0                           |

The charter expected some results at rest to stand when one of the three wires goes. They do not: the servo's pin leaks and the servo draws, so each wire joins what the others stand on. It also expected the capacitor to run the solves. Nothing at rest reads a farad.

### D992: The study of a circuit is one kind, and "states" says that it is at rest

There was a kind `circuit` already: a board of a script, fed at two pins by the study and followed over time. The same word stays for a circuit that an assembly wires. `"states": "all"` says "at rest, with its own sources, in every state that its file declares". Without it a study means what it always did, and its saved form is the same.

At rest a study has no sources of its own, no time and no step: those of the circuit count. A limit then says where with `on`, a part or a pin: `current` of a source or a regulator, `voltage` of a part or a pin.

Two kinds would have meant two words for one thing, and one kind that guesses from the file would have changed what a saved study means when a wire is added.

The example's study asks whether the supply carries the servo. It is meant to fail, and it does.

### D993: What nobody knows is never "passed", and what is assumed is counted

A failed test says why in words: the range, how many states, and on how many assumed numbers. "Not clear" stands in the list as "nobody can say", also when a number beside it keeps its limit. What nothing holds fails by name (D926). A study at rest about something that nothing holds is "not clear", and says what is loose.

The verdict is from the numbers as they came out, not from the rounded ones that are told.

### D994: The circuit travels with the drawing as its own USD

What an assembly draws (`Plan`, `Build`) carries the text of its circuits, as it already did for the boards of a script. The list, a study and the check over the model read that text and not the project's files, so what is tested is what is drawn. A circuit that cannot be read travels as its reason.

The text ends with a sum over itself. Writing it no longer reads it back, which took longer than all the rest. Instead whoever opens it checks the sum. The last four that were opened are kept. A build of the worked example takes about 80 ms, about 20 of them for this; the 20 are worked out from the parts, not measured against the build before.

### What the list says

7 tests: 4 pass and 3 fail.

| Test                                        | Verdict                         |
| ------------------------------------------- | ------------------------------- |
| The regulator of the Pico gets 1.8 to 5.5 V | Passes, 3.81 to 5.24 V          |
| `orange` of the servo can read `GP15`       | Passes                          |
| It is wired as meant                        | Passes                          |
| It keeps the rules of wiring                | Passes, 13 of 13                |
| Host gives at most 0.5 A                    | Fails, 0.06 to 1.00 A           |
| Servo gets 4.8 to 6 V                       | Fails, 4.13 to 5.23 V           |
| The supply carries the servo                | Fails, for the same two reasons |

The results at rest stand on 7 to 9 assumed numbers. The charter has 8 rows with 5 passed. The eighth, "The pointer goes where it is told", needs the trial that a circuit drives (ELC-W7) and comes with it.

### What is proved, and what is not

Proved with Kani (`core/proofs/src/circuit_tests.rs`):

- The rules as one row pass only when each passes, and fail when one fails.
- A limit held against the kept numbers says the same as the run did, and rounding claims nothing.
- The list shows what the study found: "not clear" and "not known" are never "passed".
- A run by itself never passes a test. Only its numbers do.

Compared by the example, in the build: how many tests run after each edit and which, none after it is taken back, and after every edit each kept result against that of a new record. The list in USD, read again, is the same.

Not proved:

- That a name holds all that an answer reads. A run that reads another island is refused as it runs, and the example compares, but nobody has shown it for every circuit. One case is outside the proof: a regulator that something pushes back into keeps no numbers, so nobody can say how its limit stands.
- The Swift in `App/Verify/ProjectTests.swift`, two arguments, was not compiled.

Not worked out: a limit between two pins, and watts in a study. `states` has a second word since D929. A new form of a question's text is a new name, so every study in a project runs once more after this version.
