# The link between the app and a board

`DeviceLink.tla` specifies who may make a board move, when it stops, and for which program, while the radio loses, repeats and delays frames, the board loses its power at any step and the person edits the circuit in between. The rules of each side are pure functions in `core/link` (`board::step` and `app::step`), proved with Kani in `core/proofs/src/bench_link.rs`. This model covers what Kani cannot see: the two of them together, and every order of what lies between.

## What holds

| Property             | In plain words                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `MovesOnlyArmed`     | Nothing moves but on an armed board                                                                                                   |
| `ArmsAreTaps`        | A board is armed no more often than the person tapped. No frame arms twice, and none arms after a stop that came later                |
| `StopsSoon`          | A board that moves without the person's word for the program that it moves by stops within two leases and a tick, whatever is lost    |
| `StopsInOneLease`    | The same within one lease. The code gives a lease of three ticks, so the board stops at the fourth tick at the latest, which is 0.4 s |
| `ArmedForItsProgram` | An armed board holds the program that the arming frame named, and takes no other                                                      |

The word is gone when the person takes it back, and also when they edited the circuit and then allowed the edited one to move: that is no word for the old program, by which the board may still move.

## What must fail

| Configuration         | The rule that is left out                                                                 | What breaks          |
| --------------------- | ----------------------------------------------------------------------------------------- | -------------------- |
| `mistake-no-echo`     | A frame that moves the board answers its newest tick                                      | `StopsSoon`          |
| `mistake-no-once`     | A counter counts once                                                                     | `ArmsAreTaps`        |
| `mistake-wrapping`    | Counters are plain numbers and never begin again                                          | `ArmsAreTaps`        |
| `mistake-no-name`     | The "arm" names a program, and the board holds it against its own                         | `ArmedForItsProgram` |
| `mistake-write-armed` | An armed board takes no program                                                           | `ArmedForItsProgram` |
| `mistake-not-told`    | The app asks and beats only while the board says that it holds the open circuit's program | `StopsInOneLease`    |

## What the code replays

The four `trace-*` configurations are no mistakes. Each says that a place cannot be reached, so TLC gives the shortest run to it: a board that stops by itself after a beat, a second arm after a stop, a new link while the old one's frames are still about, and an arm for the circuit after an edit. `DeviceLink/traces.py` writes the runs into `DeviceLink/traces.rs`, with TLC's word at every moment for which of all frames ever sent the board can take. The proofs take `board::step` through each: it stands where the model stands, takes what the model takes, and refuses the rest.

## Run it

```sh
scripts/specs.sh fast                         # with the fast checker
python3 specs/bench/configs/generate.py       # after a change to its tables, or to the model
python3 specs/bench/DeviceLink/traces.py      # after a change to the model, with TLC
```

`configs/generate.py` writes the configurations, `expected.json` and `DeviceLink/drift.json`. `scripts/specs.sh` begins with its `--check`, which fails when one of them is not what the tables give, when the runs are of another model, when `app::Event` or `board::Event` has an event that the table `ACTIONS` gives no action of the model for, and when `app.rs` or `board.rs` has changed and no page in `DeviceLink/reviews/` says why the model still holds.

## What it leaves out

- The cipher. A frame of a session that nobody with the key made is left out, so that HMAC cannot be forged is an assumption.
- Sliders and the pieces of a program. Kani proves that such a frame changes only the newest counter, and that a program is taken only whole.
- The other three conditions of ELC-I14: the rules of safety, the confirmed bench, and the kind of board, which is a constant here. They are decided in the app alone.
- The number of a session. Here it goes up at every link; that a write to flash which is cut never takes it back is Kani's.
- That the board's clock ticks every 100 ms.
- Runs of more than three sessions, six ticks or six frames in a session, and two taps. Each configuration has its own bounds.
