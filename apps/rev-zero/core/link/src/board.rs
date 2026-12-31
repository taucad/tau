//! The board's side of a link, as one step from a state and an event to a new state and what its pins do. Nothing moves but
//! on an armed board.
//!
//! [`step`] is the rule, over a small state and with no bytes in it. `specs/bench/DeviceLink.tla` is about it and `app::step`.
//! [`Board`] is what the firmware calls: it reads and proves the bytes, asks the rule, and keeps the program and its numbers.
//!
//! What the firmware does with it:
//!
//! ```text
//! at the start           Board::new, with the key that uf2::read_key finds
//! whenever wants_number  session::next, write that copy, read both again, and Board::number when session::newest gives it
//! may be found           only while wants_number is false
//! a central subscribed   Board::connected, with 8 bytes of noise. Never on a link for which frame::is_wide_enough is false
//! the link is gone       Board::gone
//! a frame was written    Board::hear, and then the pins
//! every 20 ms            Board::step, then the pins, and send the packet that it gives, if any
//! the pins               Board::pin for 0 to 7. A pin that none of them names is an input
//! ```

use super::frame::{self, Frame, Kind, Mode, Offer, Packet, Told};
use super::hmac::{Cipher, Key, Sum, cut, is_same};
use super::table::{self, CHANNELS, Out, STEP_MILLIS, Table, VALUES};
use super::take::{Refused, Taker};

/// The service that a board offers over Bluetooth, in the order in which it is written: e5f40ef9-e275-4092-aa82-cda5b0311409.
pub const SERVICE: u128 = 0xe5f40ef9_e275_4092_aa82_cda5b0311409;
/// The app writes frames to it, with or without an answer.
pub const TO_BOARD: u128 = 0x8e13f5ad_9e62_41c3_ae72_4c03db40829b;
/// The board sends frames from it, as notifications.
pub const FROM_BOARD: u128 = 0xceb8bf3f_5d41_4ea8_a15e_92d56d32aa44;

/// The kinds of board.
pub const PICO_W: u16 = 1;

/// The kind that `tau:elec:controller:board` names, or `None` for one that no firmware is made for.
pub fn kind_of(token: &str) -> Option<u16> {
    match token {
        "rp2040-pico-w" => Some(PICO_W),
        _ => None,
    }
}

/// How long the board's tick is, in thousandths of a second: at least twice the worst time from a write to its answer, in steps
/// of 100, and never less. ELC-W9 measures that time on a real board.
pub const TICK_MILLIS: u32 = 100;
/// How many ticks the board goes on without hearing from the app.
pub const LEASE_TICKS: u8 = 3;
const STEPS_A_TICK: u8 = (TICK_MILLIS / STEP_MILLIS) as u8;
const _: () = assert!(TICK_MILLIS.is_multiple_of(STEP_MILLIS) && TICK_MILLIS >= 100);

/// The longest wave that a board makes, in microseconds: the chip counts them in 16 bits.
pub const LONGEST_PERIOD: u32 = 65_535;

/// Whether this kind of board can give every channel what it asks for. The radio of a Pico W has the pins 23, 24, 25 and 29 for
/// itself. Its chip makes waves in eight pairs of pins: pins that are 16 apart are the same wave, and a pair has one length.
pub fn fits(kind: u16, table: &Table) -> bool {
    if kind != PICO_W {
        return false;
    }
    let channels = if (table.channels as usize) < CHANNELS { table.channels as usize } else { CHANNELS };
    let mut at = 0;
    while at < channels {
        let one = &table.channel[at];
        if one.pin > 28 || (one.pin > 22 && one.pin < 26) {
            return false;
        }
        if one.kind == table::Kind::Pwm {
            if one.period > LONGEST_PERIOD {
                return false;
            }
            let mut before = 0;
            while before < at {
                let other = &table.channel[before];
                let is_pair = other.kind == table::Kind::Pwm && other.pin / 2 % 8 == one.pin / 2 % 8;
                if is_pair && (other.period != one.period || other.pin % 2 == one.pin % 2) {
                    return false;
                }
                before += 1;
            }
        }
        at += 1;
    }
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Link {
    /// Nobody is connected, or the board waits for a number for its next session.
    Alone,
    /// Somebody is connected and has not proved to be the holder of the key.
    Offered,
    Linked,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct State {
    pub link: Link,
    pub mode: Mode,
    /// The number of the session.
    pub session: u32,
    /// Somebody was linked under this number, or it was never written to flash. The next link needs another.
    pub is_used: bool,
    /// The board's clock in this session.
    pub tick: u32,
    /// Ticks left before the board stops by itself.
    pub lease: u8,
    /// The newest counter that it took in this session.
    pub last: u32,
    /// The sum of the program that it holds.
    pub holds: Option<Sum>,
    /// The sum that the frame named which armed it.
    pub armed_for: Sum,
}

impl State {
    pub const START: State = State {
        link: Link::Alone,
        mode: Mode::Idle,
        session: 0,
        is_used: true,
        tick: 0,
        lease: 0,
        last: 0,
        holds: None,
        armed_for: [0; 16],
    };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// The next session's number is in flash.
    Number(u32),
    /// Somebody connected.
    Connected,
    /// The holder of the key answered the offer of this session.
    Linked,
    /// The radio says that the link is gone.
    Gone,
    /// A frame of the app whose proof is right.
    Heard { session: u32, counter: u32, answers: u32, what: What },
    /// The first piece of a program came.
    Forget,
    /// A whole program came, with its sum.
    Program(Sum),
    /// [`TICK_MILLIS`] have passed.
    Tick,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum What {
    Arm(Sum),
    Beat,
    Stop,
    /// A slider or a piece of a program. It changes nothing here but the newest counter.
    Other,
}

/// Whether a frame is taken. A counter is taken once, as a plain number, and never the last one that there is. An "arm" and a
/// "beat" answer the tick of now. A "stop" of the session is always taken, since it can only stop.
pub fn takes(state: &State, session: u32, counter: u32, answers: u32, what: What) -> bool {
    if state.link != Link::Linked || session != state.session {
        return false;
    }
    let is_new = counter > state.last && counter != u32::MAX;
    match what {
        What::Stop => true,
        What::Other => is_new,
        What::Beat => is_new && answers == state.tick && state.mode == Mode::Armed,
        What::Arm(names) => is_new && answers == state.tick && state.mode == Mode::Idle && is_held(state, &names),
    }
}

fn is_held(state: &State, names: &Sum) -> bool {
    match &state.holds {
        Some(holds) => is_same(holds, names),
        None => false,
    }
}

/// Without a word and without pulses.
fn quiet(state: State) -> State {
    State { mode: Mode::Idle, lease: 0, ..state }
}

pub fn step(state: State, event: Event) -> State {
    match event {
        // A number that is not higher than every one before is no number, so that no session comes twice.
        Event::Number(number) if state.link == Link::Alone && number > state.session => {
            State { session: number, is_used: false, ..state }
        }
        Event::Connected if state.link == Link::Alone && !state.is_used => State { link: Link::Offered, ..state },
        // Only an offer can be answered. A second answer would give the counters of the session again.
        Event::Linked if state.link == Link::Offered => {
            State { link: Link::Linked, is_used: true, tick: 0, last: 0, holds: None, ..quiet(state) }
        }
        Event::Gone => State { link: Link::Alone, ..quiet(state) },
        Event::Heard { session, counter, answers, what } if takes(&state, session, counter, answers, what) => {
            let last = if counter > state.last { counter } else { state.last };
            match what {
                What::Arm(names) => {
                    State { mode: Mode::Armed, lease: LEASE_TICKS, armed_for: names, last, ..state }
                }
                What::Beat => State { lease: LEASE_TICKS, last, ..state },
                What::Stop => State { last, ..quiet(state) },
                What::Other => State { last, ..state },
            }
        }
        Event::Forget if state.mode == Mode::Idle => State { holds: None, ..state },
        Event::Program(sum) if state.link == Link::Linked && state.mode == Mode::Idle => {
            State { holds: Some(sum), ..state }
        }
        Event::Tick if state.link == Link::Linked => {
            // After the last number of a tick there is none to answer, so the link ends.
            if state.tick == u32::MAX {
                return State { link: Link::Alone, ..quiet(state) };
            }
            let state = State { tick: state.tick + 1, ..state };
            match state.mode {
                Mode::Armed if state.lease == 0 => State { mode: Mode::Safe, ..state },
                Mode::Armed => State { lease: state.lease - 1, ..state },
                _ => state,
            }
        }
        _ => state,
    }
}

/// What the app proves in its "hello": with the board's key, over the session, the board's challenge, its own bytes and the
/// link's version.
pub(crate) fn hello(cipher: &impl Cipher, key: &Key, session: u32, challenge: &Sum, own: &Sum) -> Sum {
    cut(cipher.hmac(key, &[b"hello", &session.to_le_bytes(), challenge, own, &[frame::VERSION]]))
}

/// The key of a session.
pub(crate) fn session_key(cipher: &impl Cipher, key: &Key, session: u32, own: &Sum) -> Key {
    cipher.hmac(key, &[b"session", &session.to_le_bytes(), own])
}

#[derive(Clone, Copy, Debug)]
pub struct Board {
    pub(crate) kind: u16,
    pub(crate) firmware: u16,
    pub(crate) key: Option<Key>,
    pub(crate) state: State,
    pub(crate) challenge: Sum,
    pub(crate) link_key: Key,
    pub(crate) taker: Taker,
    pub(crate) refused: u8,
    /// Has as many values and channels as it has only while `state.holds` is something, and is empty otherwise.
    pub(crate) table: Table,
    pub(crate) now: [i64; VALUES],
    pub(crate) asked: [i64; VALUES],
    /// How many steps of [`STEP_MILLIS`] have passed since the last tick.
    pub(crate) steps: u8,
}

#[cfg(not(kani))]
use super::hmac::Sha;

#[cfg(not(kani))]
impl Board {
    /// Somebody connected and listens. `noise` is 8 bytes from the chip, which nothing rests on.
    pub fn connected(&mut self, noise: [u8; 8]) {
        self.connected_by(&Sha, noise);
    }

    /// The bytes of one write. What is no right frame of this session changes nothing.
    pub fn hear(&mut self, bytes: &[u8]) {
        self.hear_by(&Sha, bytes);
    }

    /// [`STEP_MILLIS`] have passed: the values go on, and every fifth time the board ticks. Gives what to send.
    pub fn step(&mut self) -> Option<Packet> {
        self.step_by(&Sha)
    }
}

impl Board {
    /// A board that has just started. It holds no program and drives nothing. Without a key it speaks to nobody.
    pub fn new(kind: u16, firmware: u16, key: Option<Key>) -> Board {
        Board {
            kind,
            firmware,
            key,
            state: State::START,
            challenge: [0; 16],
            link_key: [0; 32],
            taker: Taker::EMPTY,
            refused: 0,
            table: Table::EMPTY,
            now: [0; VALUES],
            asked: [0; VALUES],
            steps: 0,
        }
    }

    /// Whether it needs a number for its next session. A number is used up when the holder of the key is linked and at every
    /// start, so a stranger who connects again and again wears out no flash.
    pub fn wants_number(&self) -> bool {
        self.key.is_some() && self.state.link == Link::Alone && self.state.is_used
    }

    /// The next session's number, when it is in flash.
    pub fn number(&mut self, number: u32) {
        self.state = step(self.state, Event::Number(number));
    }

    /// The link is gone. The pins stop at once, and the program stays until the next link so that they keep what `unarmed` says.
    pub fn gone(&mut self) {
        self.state = step(self.state, Event::Gone);
    }

    /// Whether the channels give what the program says.
    pub fn is_moving(&self) -> bool {
        self.state.mode == Mode::Armed
    }

    /// Whether the holder of the key is linked.
    pub fn is_linked(&self) -> bool {
        self.state.link == Link::Linked
    }

    /// The pin of a channel and what it does now. `None` when the program has no such channel.
    pub fn pin(&self, channel: usize) -> Option<(u8, Out)> {
        if channel >= CHANNELS || channel >= self.table.channels as usize {
            return None;
        }
        let channel = &self.table.channel[channel];
        Some((channel.pin, table::out(channel, &self.now, self.is_moving())))
    }

    pub(crate) fn connected_by(&mut self, cipher: &impl Cipher, noise: [u8; 8]) {
        self.gone();
        let Some(key) = &self.key else { return };
        self.challenge = cut(cipher.hmac(key, &[b"challenge", &self.state.session.to_le_bytes(), &noise]));
        self.state = step(self.state, Event::Connected);
        self.steps = 0;
    }

    pub(crate) fn hear_by(&mut self, cipher: &impl Cipher, bytes: &[u8]) {
        match self.state.link {
            Link::Alone => {}
            Link::Offered => self.answered(cipher, bytes),
            Link::Linked => {
                if let Some(frame) = frame::read_proved(cipher, &self.link_key, self.state.session, bytes) {
                    self.take(cipher, &frame);
                }
            }
        }
    }

    fn answered(&mut self, cipher: &impl Cipher, bytes: &[u8]) {
        let (Some(key), Some((frame, proof))) = (&self.key, frame::read(bytes)) else { return };
        if frame.kind != Kind::Hello || frame.session != self.state.session {
            return;
        }
        let own: Sum = frame::part(&frame.content, 0);
        if !is_same(&hello(cipher, key, frame.session, &self.challenge, &own), &proof) {
            return;
        }
        self.link_key = session_key(cipher, key, frame.session, &own);
        self.state = step(self.state, Event::Linked);
        self.taker.taken = 0;
        self.refused = 0;
        self.table = Table::EMPTY;
    }

    /// A frame of this session whose proof is right.
    pub(crate) fn take(&mut self, cipher: &impl Cipher, frame: &Frame) {
        let sum: Sum = frame::part(&frame.content, 0);
        let what = match frame.kind {
            Kind::Arm => What::Arm(sum),
            Kind::Beat => What::Beat,
            Kind::Stop => What::Stop,
            Kind::Set | Kind::Piece | Kind::Last => What::Other,
            // The board's own kinds, sent back to it, and an answer to an offer that is over.
            Kind::Offer | Kind::Tick | Kind::Hello => return,
        };
        let (session, counter, answers) = (frame.session, frame.counter, frame.answers);
        if !takes(&self.state, session, counter, answers, what) {
            return;
        }
        self.state = step(self.state, Event::Heard { session, counter, answers, what });
        match frame.kind {
            Kind::Set => {
                let (value, number) = frame::read_set(&frame.content);
                self.set(value as usize, number);
            }
            // An armed board takes no program, so what it runs cannot change under the person's word.
            Kind::Piece if self.state.mode == Mode::Idle => {
                if answers == 0 {
                    self.state = step(self.state, Event::Forget);
                    self.table = Table::EMPTY;
                    self.refused = 0;
                }
                if let Err(why) = self.taker.piece(answers, &frame.content[..frame.length]) {
                    self.refused = why as u8;
                }
            }
            Kind::Last if self.state.mode == Mode::Idle => match self.whole(cipher, answers, &sum) {
                Ok(table) => {
                    self.state = step(self.state, Event::Program(sum));
                    self.now = table::begin(&table);
                    self.asked = self.now;
                    self.table = table;
                    self.refused = 0;
                }
                Err(why) => self.refused = why as u8,
            },
            _ => {}
        }
    }

    fn whole(&mut self, cipher: &impl Cipher, length: u32, sum: &Sum) -> Result<Table, Refused> {
        let table = self.taker.last(cipher, length, sum)?;
        if fits(self.kind, &table) { Ok(table) } else { Err(Refused::Board) }
    }

    fn set(&mut self, value: usize, number: i64) {
        if value < VALUES && value < self.table.values as usize && self.table.value[value].is_live {
            self.asked[value] = number;
        }
    }

    pub(crate) fn step_by(&mut self, cipher: &impl Cipher) -> Option<Packet> {
        // A value stands still while the board is not armed, so it goes on from where its pin left off and never jumps there.
        if self.state.mode == Mode::Armed {
            table::tick(&self.table, &mut self.now, &self.asked);
        }
        self.steps += 1;
        if self.steps < STEPS_A_TICK {
            return None;
        }
        self.steps = 0;
        self.state = step(self.state, Event::Tick);
        let session = self.state.session;
        match self.state.link {
            Link::Alone => None,
            Link::Offered => {
                let offer = Offer {
                    version: frame::VERSION,
                    kind: self.kind,
                    firmware: self.firmware,
                    challenge: self.challenge,
                };
                let frame = frame::frame(Kind::Offer, session, 0, 0, &offer.write());
                Some(frame::write(cipher, self.key.as_ref()?, &frame))
            }
            Link::Linked => {
                let told = Told {
                    mode: self.state.mode,
                    kind: self.kind,
                    refused: self.refused,
                    holds: self.state.holds,
                };
                let tick = self.state.tick;
                Some(frame::write(cipher, &self.link_key, &frame::frame(Kind::Tick, session, tick, tick, &told.write())))
            }
        }
    }
}
