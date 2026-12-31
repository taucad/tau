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

Nothing is decided here yet.
