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
| ELC-W9  | The firmware of the Pico W                                        | D950 to D954 |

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

Proved with Kani (`core/proofs/src/electronics_usd.rs`): the versions, the ranges, the laws of each kind, regulator, servo, pins, a net's role, that one join makes one of exactly two sets, the ground, and the channels. Products of two numbers are asked of a few numbers, not of all: the tolerance, torque times speed, and ohms times the limit.

Not proved: that the reader takes the right attribute for a number. The example holds its parts, pins and joins against the design's.

### D908: What is written is the whole circuit in one layer, and is read again before it is given

The writer writes every part out, without references, and only what differs from what holds anyway. It then reads its own text, and gives nothing when that is not the same circuit to the bit. A drive has 32 bits in USD, so its torque may differ by a millionth part. Joints stand there with their limits and drive alone. The bodies and shapes stay in the files that they came from, so a check of physics finds no body at that joint.

### D909: How far a program can go is worked out before it runs

`program/reach.rs` gives the least and the most of every value, whatever a person asks and however long it takes. A sum, a product, a least or a most of two spans has its ends at the ends of the spans, and so has a division whose divisor cannot be nought. One whose divisor can be nought can come out anywhere. A wave whose reach leaves the pulses that a servo takes is refused, with both ranges.

A value that states no least or no most has the table's bound there, also where its reach is less. So the worked example's program is 112 bytes with the sum `f89835bc0c3652245444eb3524d42ae4`. With the servo's 0.5 and 2.4 ms stated on the pulse it is the table that `core/link` is proved with, `b591d34c86afb1958e78fa05578236f9`.

Proved: sums, differences, least and most for all numbers; the two steps of the worked example that multiply and divide, for every angle; that a value stays in reach from tick to tick when what is wanted of it is; and that a number is counted within the bound, or refused.

Not proved: the same for every product and every quotient, which Kani does not finish, and that the steps of a table are the formula as it was read. For the first the argument is that each only rises or only falls in either number while the other stands still. The example ran 20,000 made-up programs, with 2.9 million numbers, and none left its reach.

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

`pin-current` needs the amperes of a solve and always answers "not known" here. It is no rule of safety.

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

Not proved: what happens between moments. A theorem says that a servo at its greatest speed is not pushed further, not that it never gets there, which needs the real numbers. That the numbers of a part are true is not proved either, and that the program writes these parts waits for ELC-W5.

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

### D954: The image is the same bytes in every folder, whole sectors long, and kept nowhere

CI builds it in two folders, compares, and says its size and sum. It does not keep the image, which holds the radio's Bluetooth firmware (ELC-Q8). The files of the radio are fetched by commit and sum.

The key's page stands apart from the image, and the chip's boot ROM writes a file with a gap wrongly unless every sector before the last is whole (RP2040-E14). So the image is filled to a whole sector when it is cut out. `uf2::Flash` does not ask for that yet, and its proof does not hold it.

### Not proved

- That the loop does what D950 says. It was read, and run in the emulator: the README has the list.
- Everything about a real board: the radio, its Bluetooth firmware 0065 under Embassy's driver, what an iPad grants, the copy of the file, the time from a write to its answer, what the servo takes.
- That the pins follow `Board::pin` in every case. `src/pins.rs` was read against the datasheet, and seen in the emulator for waves and low, not for high and open.
