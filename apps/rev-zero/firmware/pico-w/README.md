# Rev0 for the Raspberry Pi Pico W

The firmware that Rev0 installs on a Pico W. It holds the board's end of [the link](../../docs/decisions/electronics.md#the-link-elc-w8), runs the program that the app sends, and moves nothing that the person did not allow. What it does with a frame is decided in `core/link`, which the app has too, and proved there. Here is only what carries that out.

**It has not run on a real board.** Everything below was checked on a computer, on 2026-12-31.

**Every build of the app has the image** (`scripts/firmware.sh`). It holds the Bluetooth firmware of the radio's chip, whose terms are still not written down anywhere we found. Tau decided on 2027-01-01 to pass it on for now, and may change that (ELC-Q8, D963). The files of the radio are not in this repository: `tools/fetch-radio.sh` fetches each from one commit and checks its sum.

## What it does

- **At a start nothing is driven.** Every pin stays the input with its pull down that the chip makes it. The board has no program until the app sends one.
- It reads its key from the flash. Without a whole key it cannot be found, and its light blinks quickly.
- Once the radio is up it writes the next number of a session, reads it back, and only then can be found: by the service in its first packet, under the name "Rev0 Pico W". The light blinks slowly.
- A central that listens over packets of at least 64 bytes gets the offer, and the app answers it. The light is steady while the app is linked. Who has not linked after 10 seconds is sent away, and so is who stops listening.
- Every 20 ms the board takes one step, and after each step, frame and lost link the pins are what `Board::pin` says. A pin that the program does not name is an input.
- It stops when the app says so, when the link ends, and by itself at the fourth tick of 100 ms without an answer. A pulse that has begun ends as it was meant, so a stop is at most one wave later on the pin: 20 ms for a servo.
- If the loop hangs, the watchdog starts the chip anew within 200 ms. It also does so when the radio's chip has not answered for 10 seconds. A panic does it at once.
- There is no pairing by the system, no Wi-Fi network and no USB.

|                                                              |                                                                                                                                    |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Kind of board, version of the link, version of this firmware | 1, 1, 1 (`FIRMWARE` in `src/main.rs`)                                                                                              |
| Image                                                        | 372,736 bytes: 91 whole sectors, 18 % of the flash                                                                                 |
| SHA-256                                                      | In `image.sha256`. CI holds each build against it, and the app takes no other                                                      |
| A board's file                                               | 745,984 bytes: 1,457 blocks                                                                                                        |
| Memory                                                       | 25,628 bytes fixed of 270,336. The stack has the rest, and in the emulator never came near it: 236,852 bytes were not written once |

## Build

Needs Rust through `rustup`, `curl` and Python 3.

```sh
tools/build.sh                                  # out/rev0-pico-w.bin, its size and its sum
cd desk && cargo build                          # the app's half on a computer
target/*/debug/desk file ../out/rev0-pico-w.bin <key, 64 digits> board.uf2
python3 -I ../tools/image.py check board.uf2 ../out/rev0-pico-w.bin <key>
```

The app does what `desk file` does: it carries `rev0-pico-w.bin` and writes the file with `uf2::Flash::write` and a new key.

The image is the same bytes in every folder. Two things make it so. `build.sh` takes the names of folders out of it. And `link` here is a link in the file system to `core/link`, so that the crate lies inside this workspace: cargo names a crate from outside by its whole path, and the order in the image follows from the names. CI builds it in two folders and compares. A Mac was not compared with Linux.

**The image ends at a whole sector.** Between it and the key is a gap, and the chip's boot ROM writes a file with a gap wrongly unless every sector before the last is whole (RP2040-E14, page 603 of the datasheet). `image.py` fills the last sector and refuses a file that has one that is not whole.

## Check it without a board

`tools/talk.py` runs the image's own code on an emulated RP2040, with its own key, flash, pins, watchdog and Bluetooth host. The emulator has no radio. So one build, `wire`, speaks to its radio over a serial line instead, and at the other end is Bumble's emulated radio with an iPad on it. The iPad speaks through `desk app`, which is the app's half of the link crate.

```sh
tools/build.sh && tools/build.sh wire
npm install --prefix <folder> rp2040js@1.4.4
pip install bumble==0.0.236
python tools/talk.py <folder> <the RP2040's boot ROM b2, 16 KB>
```

| Done                                                                          | Seen                                                                                                                      |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Installed with a key, plugged in                                              | Found by its service after one number is written. No pin changes                                                          |
| Linked, the worked example's program sent                                     | 112 bytes in 6 frames, no frame over 53 bytes. `GPIO15` is low and no other pin changes                                   |
| Allowed                                                                       | Pulses of 1,450 us, one every 20.000 ms                                                                                   |
| Asked for 180 degrees                                                         | 2,400 us, by at most 51 us from pulse to pulse, no wave cut or doubled                                                    |
| Stopped                                                                       | The last pulse is whole, and none follows                                                                                 |
| The old "arm", an old "beat", a spoilt frame, nonsense                        | Nothing changes. A write of 54 bytes is refused with 0x0D                                                                 |
| The app falls silent while it moves                                           | It stops by itself 4 ticks after the last one that was answered, and stays so                                             |
| The link drops while it moves                                                 | At most one pulse more. The next link has a new number, no program, and takes no frame of the first                       |
| The processor hangs while it moves                                            | The watchdog starts the chip anew after 194 to 196 ms, and no pulse follows                                               |
| An app with another key                                                       | It is told so and gets nothing. It is sent away after 10 s, and no number is used up                                      |
| Packets of 20 bytes                                                           | The board says nothing                                                                                                    |
| The power cut in 3 erasures and 3 writes of the number, half of the bits done | The number never goes back, and the board links again under a higher one. An erasure of 400 ms does not wake the watchdog |
| Installed again with a new key                                                | The number goes on                                                                                                        |
| A key with one bit wrong                                                      | It cannot be found, writes nothing and moves nothing                                                                      |
| Seven formulas of 15 steps and eight waves                                    | A tick every 99.9 ms, and every wave whole                                                                                |
| The board's own image, which finds no radio in the emulator                   | It starts anew every 10 s, changes no pin and uses up no number                                                           |

In the emulator the ROM's two routines that erase and write flash, and what a cut does to them, are the emulator's own. So are its waves, which follow the datasheet's text.

## The chip's facts

Read in the [RP2040 datasheet](https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf), build date 2026-11-19, and the [Pico W datasheet](https://datasheets.raspberrypi.com/picow/pico-w-datasheet.pdf). The pages are those printed at the foot.

| What the link crate or this firmware rests on                                    | Where                  | It says                                                                                                                                                                                          |
| -------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The pins 23, 24, 25 and 29 are the radio's                                       | Pico W, 7              | "wireless power on", "wireless SPI data/IRQ", "wireless SPI CS", "wireless SPI CLK/ADC mode (ADC3) to measure VSYS/3"                                                                            |
| Pins 16 apart are the same wave, and pins 2n and 2n + 1 are the two of one maker | RP2040, 498, table 536 | "GPIO16 is PWM0 A, GPIO17 is PWM0 B"; "the same signal will appear on each GPIO"                                                                                                                 |
| The two of a maker have one period                                               | 498, 503               | There is one `TOP` for each                                                                                                                                                                      |
| The longest wave is 65,535 us, at one count a microsecond                        | 498, 500               | The counter has 16 bits and a period has at most 65,536 counts. For a pin that is high all the time the compare value is the period itself, which has to fit into 16 bits, so 65,535 is the most |
| A new length and a new period count from the next wave on                        | 501                    | "the changes are not captured by the PWM output until the next wrap"                                                                                                                             |
| A pin is an input with its pull down before it is told otherwise                 | 292                    | `IE` 1, `PDE` 1, `PUE` 0                                                                                                                                                                         |
| The watchdog counts twice as fast as it says                                     | 609, RP2040-E1         | Embassy doubles what it loads                                                                                                                                                                    |
| The noise of the challenge                                                       | 217                    | "does not meet the requirements of randomness for security systems". Nothing rests on it                                                                                                         |
| The file's family, 256 bytes a block                                             | 143                    | `0xe48bff56`                                                                                                                                                                                     |
| A gap in a file needs whole sectors before it                                    | 603, RP2040-E14        | Above. The link crate does not hold this                                                                                                                                                         |

## At a desk

What only a real board can show, and ELC-W9 is accepted on:

1. The file with its gap goes from the iPad to the drive, and the light blinks slowly.
2. The app finds the board, links, and the worked example's servo moves and stops.
3. **The time from a write to its answer.** Write any frame with an answer asked for and measure the worst of some hundred. A tick is at least twice that (ELC-D40). The board asks the iPad for a connection every 15 ms, the quickest that Apple's guidelines have (R32, 57.6), and what the iPad grants is not known.
4. What the SG90 takes at rest and held still for a second.
5. The app put away while the servo moves: it stops.

The first trial firmware had another address on the same board, so to the iPad this one is a new device.

## What is in here

|                               |                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------- |
| `src/control.rs`              | The one owner of the board, the pins and the watchdog, in an interrupt above the radio's work       |
| `src/air.rs`                  | Bluetooth: when the board can be found, and the way of a frame                                      |
| `src/pins.rs`, `src/flash.rs` | The pins and waves. The key and the number                                                          |
| `src/main.rs`                 | The start, the radio's chip and the light. It follows `trouble`'s `examples/rp-pico-w` at `a146dcf` |
| `desk/`                       | The app's half on a computer                                                                        |
| `tools/`                      | The build, the radio's files, the checker, the emulator and what is said to it                      |

## Licences

Every crate in the image is under MIT, Apache 2.0, BSD or 0BSD, or a choice that has one of them. The second boot stage and the program for the radio's bus are Raspberry Pi's, under BSD with three clauses. The Wi-Fi firmware may be passed on with its notice (`radio/LICENSE-permissive-binary-license-1.0.txt`). The Bluetooth firmware and the radio's settings come from `cyw43-driver`, which is MIT but says nothing of these files: ELC-Q8. The app names all of it in its list of licences, from `core/licences/Rev0 for the Pico W.txt`. `python3 -I tools/licences.py` writes that file, and CI checks it. The texts that were read are in the spike's account in Tau Brain (`research/artifacts/rev0-electronics-charter/spike/firmware/README.md`).
