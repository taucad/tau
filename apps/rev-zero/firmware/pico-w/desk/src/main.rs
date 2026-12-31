//! The app's half of the link, from the crate that the app has.
//!
//! ```text
//! desk file <image> <key> <to>   writes the file for one board. The key is 64 digits
//! desk app <key>                 the app's side of one link. One line in, one line out:
//!     hear <bytes> <own>         nothing | taken [bytes to send] | stranger | version <number>
//!     open | busy | shut         opens the worked example's circuit, one with the most that a table can hold, or none
//!                                [bytes to send]
//!     piece | back | set <v> <n> [bytes to send]
//!     allow | agrees | allowed   true | false
//!     told                       what the board said last
//!     gone                       the link is gone
//! ```

use std::io::{BufRead, Write};
use std::{env, fs, io};

use rev_zero_link::app::{App, Heard, Open};
use rev_zero_link::board::{PICO_W, fits, kind_of};
use rev_zero_link::frame::Packet;
use rev_zero_link::hmac::Key;
use rev_zero_link::table::{self, BYTES, Channel, Kind, ONE, Step, Table, Unarmed, Value};
use rev_zero_link::uf2::{self, BLOCK};
use sha2::{Digest, Sha256};

/// The worked example of the charter, as its proof has it (core/proofs/src/bench_link.rs): one servo on GPIO 15, 0 to 180
/// degrees, at most 240 a second, from 90.
const EXAMPLE: &str = "543102010300000000000000000095ba0a00000000001c4e0e00000000804a5d05000000000000f401000000000000\
    60090000000000000000000000000000aa050000000000000700f4010000000000000100000095ba0a0000000005006c07\
    00000000000004020f01204e00000100";
/// The first 16 bytes of its SHA-256.
const EXAMPLE_SUM: &str = "b591d34c86afb1958e78fa05578236f9";

fn bytes(digits: &str) -> Vec<u8> {
    (0..digits.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&digits[at..at + 2], 16).unwrap())
        .collect()
}

fn part<const N: usize>(digits: &str) -> [u8; N] {
    bytes(digits).try_into().expect("a number of another length")
}

fn digits(packet: Option<Packet>) -> String {
    packet.map_or(String::new(), |packet| {
        packet.bytes().iter().map(|byte| format!("{byte:02x}")).collect()
    })
}

fn write_file(image: &str, key: &Key, to: &str) {
    let image = fs::read(image).unwrap();
    let flash = uf2::flash(PICO_W).unwrap();
    let mut file = Vec::new();
    for block in 0..flash.blocks(image.len()).expect("the image does not fit") {
        let mut one = [0; BLOCK];
        assert!(flash.write(&image, key, block, &mut one));
        file.extend(one);
    }
    fs::write(to, file).unwrap();
}

/// One slider, seven formulas of the longest kind there is, which multiply and divide, and eight waves.
fn busy() -> Table {
    let mut table = Table {
        values: 8,
        channels: 8,
        ..Table::EMPTY
    };
    table.value[0] = Value {
        most: 180 * ONE,
        per_second: Some(240 * ONE),
        start: 90 * ONE,
        is_live: true,
        ..table.value[0]
    };
    for (at, value) in table.value.iter_mut().enumerate().skip(1) {
        *value = Value {
            least: 500,
            most: 2400,
            start: 1450,
            steps: 15,
            ..*value
        };
        value.formula[0] = Step::Value(at as u8 - 1);
        for pair in 0..7 {
            value.formula[1 + 2 * pair] = Step::Number(if pair % 2 == 0 { 987_654_321 } else { 987_654_320 });
            value.formula[2 + 2 * pair] = if pair % 2 == 0 { Step::Multiply } else { Step::Divide };
        }
    }
    for (at, pin) in [2, 4, 6, 8, 10, 12, 14, 16].into_iter().enumerate() {
        table.channel[at] = Channel {
            pin,
            kind: Kind::Pwm,
            period: 20_000,
            value: at.max(1) as u8,
            unarmed: Unarmed::Low,
        };
    }
    table
}

fn app(key: Key) {
    let example = bytes(EXAMPLE);
    let mut again = [0; BYTES];
    let length = table::write(&table::read(&example).unwrap(), &mut again);
    assert!(again[..length] == example);
    let kind = kind_of("rp2040-pico-w").unwrap();
    let mut program = example.clone();

    let mut app = App::new(key);
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let words: Vec<&str> = line.split(' ').collect();
        let answer = match words[..] {
            ["hear", heard, own] => match app.hear(&bytes(heard), part(own)) {
                Heard::Nothing => "nothing".into(),
                Heard::Taken(packet) => format!("taken {}", digits(packet)),
                Heard::Version(version) => format!("version {version}"),
                Heard::Stranger => "stranger".into(),
            },
            ["open"] => {
                program = example.clone();
                digits(app.open(Some(Open {
                    kind,
                    sum: part(EXAMPLE_SUM),
                })))
            }
            ["busy"] => {
                assert!(table::look_at(&busy()) == Ok(()) && fits(PICO_W, &busy()));
                let length = table::write(&busy(), &mut again);
                program = again[..length].to_vec();
                digits(app.open(Some(Open {
                    kind,
                    sum: Sha256::digest(&program)[..16].try_into().unwrap(),
                })))
            }
            ["shut"] => digits(app.open(None)),
            ["piece"] => digits(app.piece(&program)),
            ["back"] => digits(app.take_back()),
            ["set", value, number] => digits(app.set(value.parse().unwrap(), number.parse().unwrap())),
            ["allow"] => app.allow().to_string(),
            ["agrees"] => app.agrees().to_string(),
            ["allowed"] => app.is_allowed().to_string(),
            ["told"] => format!("{:?} firmware {:?}", app.told(), app.firmware()),
            ["gone"] => {
                app.gone();
                String::new()
            }
            _ => panic!("no such word: {line}"),
        };
        println!("{answer}");
        io::stdout().flush().unwrap();
    }
}

fn main() {
    let words: Vec<String> = env::args().skip(1).collect();
    match &words.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["file", image, key, to] => write_file(image, &part(key), to),
        ["app", key] => app(part(key)),
        _ => panic!("desk file <image> <key> <to>, or desk app <key>"),
    }
}
