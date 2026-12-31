//! The app's side of a link, as one step from a state and an event to a new state and what is sent.
//!
//! [`step`] is the rule, with no bytes in it. [`App`] is what the app calls: it reads and proves the bytes, asks the rule, and
//! writes what it says. Everything that keeps a board moving is an answer to a tick, so an app that is put away says nothing and
//! the board stops.
//!
//! What the app does with it:
//!
//! ```text
//! connected             App::new, with the key of the board's Keychain entry
//! a notification came   App::hear, with 16 new bytes from the system's generator, and send what it gives
//! the circuit is open,  App::open, with the kind and the sum of its controller's program, or nothing. Every edit ends the person's
//! or was edited         word, one that leaves the program as it is too. Send what it gives
//! something to send     App::piece with the program's bytes, again and again until it gives nothing. After each tick too
//! the person taps       App::allow, only when every other condition holds that `may_move` in the core asks for
//! a word is gone        App::take_back: the person stops, the app leaves the screen, a rule no longer passes. Send what it gives
//! a slider moves        App::set, and send what it gives. Also for every slider that is not at its start, once App::agrees turns
//!                       true: a program that a board has just taken begins at its starts
//! the link is gone      App::gone
//! ```

use super::board::{hello, session_key};
use super::frame::{self, CONTENT, Kind, Mode, Offer, Packet, Told};
use super::hmac::{Cipher, Key, Sum, cut, is_same};
use super::table::BYTES;
use super::take::Refused;

/// The open circuit's controller: what kind of board it is and the sum of its program.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Open {
    pub kind: u16,
    pub sum: Sum,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct State {
    /// The session that the app answered the offer of. Nought: none.
    pub session: u32,
    /// The counter of the app's newest frame in it.
    pub counter: u32,
    /// The newest tick that it heard, or nought.
    pub seen: u32,
    /// What that tick said.
    pub told: Option<Told>,
    pub open: Option<Open>,
    /// The person has said, for this link and for the circuit as it is open, that the board may move things.
    pub is_allowed: bool,
    /// The "arm" for this word has been sent.
    pub has_asked: bool,
}

impl State {
    pub const START: State =
        State { session: 0, counter: 0, seen: 0, told: None, open: None, is_allowed: false, has_asked: false };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// The app answers the offer of a session.
    Linked(u32),
    Gone,
    /// Another circuit is open, or the open one was edited in any way.
    Open(Option<Open>),
    /// The person tapped "Let it move".
    Allow,
    TakeBack,
    /// A tick of the board whose proof is right.
    Heard { session: u32, tick: u32, told: Told },
    /// A slider or a piece of a program is about to go.
    Send,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Say {
    Nothing,
    Arm { answers: u32, names: Sum },
    Beat { answers: u32 },
    Stop,
    /// What was about to go goes.
    It,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step {
    pub next: State,
    pub say: Say,
}

/// Whether the board said that it is of the open circuit's kind and holds the open circuit's program.
pub fn agrees(state: &State) -> bool {
    match (&state.told, &state.open) {
        (Some(told), Some(open)) => match &told.holds {
            Some(holds) => told.kind == open.kind && is_same(holds, &open.sum),
            None => false,
        },
        _ => false,
    }
}

fn say(state: State, say: Say) -> Step {
    // The board refuses the last number that there is, so a session ends before it.
    if state.counter >= u32::MAX - 1 {
        return Step { next: gone(state), say: Say::Nothing };
    }
    Step { next: State { counter: state.counter + 1, ..state }, say }
}

fn gone(state: State) -> State {
    State { session: 0, counter: 0, seen: 0, told: None, is_allowed: false, has_asked: false, ..state }
}

/// The person's word is gone. The board is told so when it was asked to move.
fn without_word(state: State) -> Step {
    let next = State { is_allowed: false, ..state };
    if state.is_allowed && state.session != 0 { say(next, Say::Stop) } else { Step { next, say: Say::Nothing } }
}

pub fn step(state: State, event: Event) -> Step {
    let stay = Step { next: state, say: Say::Nothing };
    match event {
        // An offer of a session that is not newer is an old one.
        Event::Linked(session) if session > state.session => {
            Step { next: State { session, ..gone(state) }, say: Say::Nothing }
        }
        Event::Gone => Step { next: gone(state), say: Say::Nothing },
        Event::Open(open) => {
            let step = without_word(state);
            Step { next: State { open, ..step.next }, ..step }
        }
        Event::Allow if state.session != 0 && !state.is_allowed && agrees(&state) => {
            Step { next: State { is_allowed: true, has_asked: false, ..state }, say: Say::Nothing }
        }
        Event::TakeBack => without_word(state),
        Event::Heard { session, tick, told } if state.session != 0 && session == state.session && tick > state.seen => {
            answer(State { seen: tick, told: Some(told), ..state })
        }
        Event::Send if state.session != 0 => say(state, Say::It),
        _ => stay,
    }
}

/// What the app says to a tick that it has just heard.
fn answer(state: State) -> Step {
    let told = match &state.told {
        Some(told) => told.mode,
        None => Mode::Idle,
    };
    let names = match &state.open {
        Some(open) => open.sum,
        None => [0; 16],
    };
    let answers = state.seen;
    if !state.is_allowed {
        // A "stop" can be lost, so it is said again to a board that is not idle.
        return if told == Mode::Idle { Step { next: state, say: Say::Nothing } } else { say(state, Say::Stop) };
    }
    if !agrees(&state) {
        return without_word(state);
    }
    match (state.has_asked, told) {
        (false, Mode::Idle) => say(State { has_asked: true, ..state }, Say::Arm { answers, names }),
        // It still stands as somebody left it. It has to be idle before it can be armed.
        (false, _) => say(state, Say::Stop),
        (true, Mode::Armed) => say(state, Say::Beat { answers }),
        // The "arm" named an older tick than this one, so it can no longer be taken: it came too late, or the board has stopped.
        (true, _) => without_word(state),
    }
}

/// What came of the bytes of one notification.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heard {
    /// Nothing that this side takes.
    Nothing,
    /// A tick or an offer was taken. Send the packet, if there is one.
    Taken(Option<Packet>),
    /// The board speaks another version of the link. When its is lower, its firmware is older, otherwise the app is.
    Version(u8),
    /// The board was installed by another Rev0: it has another key.
    Stranger,
}

/// How many ticks the app waits for the program to be held before it sends it again.
pub const AGAIN: u32 = 10;

#[derive(Clone, Copy, Debug)]
pub struct App {
    pub(crate) key: Key,
    pub(crate) link_key: Key,
    pub(crate) state: State,
    /// The offer that was answered last, and the app's own bytes in the answer.
    pub(crate) offer: Option<(Offer, Sum)>,
    /// How many bytes of the program have been sent. `None`: all, and at which tick.
    pub(crate) sent: Option<u32>,
    pub(crate) sent_at: u32,
}

#[cfg(not(kani))]
use super::hmac::Sha;

#[cfg(not(kani))]
impl App {
    /// The bytes of one notification. `own` is 16 new bytes from the system's generator, which an offer takes.
    pub fn hear(&mut self, bytes: &[u8], own: Sum) -> Heard {
        self.hear_by(&Sha, bytes, own)
    }

    /// The open circuit's controller, whenever a circuit is opened or edited. The person's word is gone.
    pub fn open(&mut self, open: Option<Open>) -> Option<Packet> {
        self.open_by(&Sha, open)
    }

    pub fn take_back(&mut self) -> Option<Packet> {
        self.go(&Sha, Event::TakeBack, &[])
    }

    /// Asks a number of a live value. Nothing when the board does not hold the open program: the number is asked again then.
    pub fn set(&mut self, value: u8, number: i64) -> Option<Packet> {
        self.set_by(&Sha, value, number)
    }

    /// The next piece of the open circuit's program, when the board is idle and does not hold it. `program` is the bytes that
    /// `table::write` gives and `sum` is over.
    pub fn piece(&mut self, program: &[u8]) -> Option<Packet> {
        self.piece_by(&Sha, program)
    }
}

impl App {
    pub fn new(key: Key) -> App {
        App { key, link_key: [0; 32], state: State::START, offer: None, sent: Some(0), sent_at: 0 }
    }

    /// The person lets it move. `false` when there is nothing to allow: the board is not linked, does not hold the open circuit's
    /// program, or has the word already.
    pub fn allow(&mut self) -> bool {
        let had = self.state.is_allowed;
        self.state = step(self.state, Event::Allow).next;
        self.state.is_allowed && !had
    }

    pub fn gone(&mut self) {
        self.state = step(self.state, Event::Gone).next;
        self.offer = None;
    }

    /// What the board said last on this link.
    pub fn told(&self) -> Option<Told> {
        self.state.told
    }

    /// The version of the board's firmware, from its offer.
    pub fn firmware(&self) -> Option<u16> {
        self.offer.map(|(offer, _)| offer.firmware)
    }

    /// Whether the person's word stands.
    pub fn is_allowed(&self) -> bool {
        self.state.is_allowed
    }

    /// Whether the board is of the open circuit's kind and holds its program.
    pub fn agrees(&self) -> bool {
        agrees(&self.state)
    }

    /// Asks the rule and writes what it says. `content` is that of a frame that is about to go, with its kind and its place.
    fn go(&mut self, cipher: &impl Cipher, event: Event, it: &[(Kind, u32, &[u8])]) -> Option<Packet> {
        let step = step(self.state, event);
        // Of the session before: a "stop" is of the link that it ends.
        let (session, counter) = (step.next.session, step.next.counter);
        self.state = step.next;
        let write = |kind, answers, content: &[u8]| {
            Some(frame::write(cipher, &self.link_key, &frame::frame(kind, session, counter, answers, content)))
        };
        match (step.say, it) {
            (Say::Arm { answers, names }, _) => write(Kind::Arm, answers, &names),
            (Say::Beat { answers }, _) => write(Kind::Beat, answers, &[]),
            (Say::Stop, _) => write(Kind::Stop, 0, &[]),
            (Say::It, [(kind, answers, content)]) => write(*kind, *answers, content),
            _ => None,
        }
    }

    pub(crate) fn open_by(&mut self, cipher: &impl Cipher, open: Option<Open>) -> Option<Packet> {
        self.sent = Some(0);
        self.go(cipher, Event::Open(open), &[])
    }

    pub(crate) fn set_by(&mut self, cipher: &impl Cipher, value: u8, number: i64) -> Option<Packet> {
        if !agrees(&self.state) {
            return None;
        }
        self.go(cipher, Event::Send, &[(Kind::Set, 0, &frame::write_set(value, number))])
    }

    pub(crate) fn piece_by(&mut self, cipher: &impl Cipher, program: &[u8]) -> Option<Packet> {
        let (Some(told), Some(open)) = (self.state.told, self.state.open) else { return None };
        if told.mode != Mode::Idle || told.kind != open.kind || agrees(&self.state) {
            return None;
        }
        if program.is_empty() || program.len() > BYTES {
            return None;
        }
        if self.sent.is_none() {
            let may_help = match Refused::read(told.refused) {
                Some(why) => why.is_of_the_way(),
                None => true,
            };
            if !may_help || self.state.seen - self.sent_at.min(self.state.seen) < AGAIN {
                return None;
            }
        }
        let from = (self.sent.unwrap_or(0) as usize).min(program.len());
        let left = program.len() - from;
        if left == 0 {
            (self.sent, self.sent_at) = (None, self.state.seen);
            return self.go(cipher, Event::Send, &[(Kind::Last, from as u32, &open.sum)]);
        }
        let length = left.min(CONTENT);
        self.sent = Some((from + length) as u32);
        self.go(cipher, Event::Send, &[(Kind::Piece, from as u32, &program[from..from + length])])
    }

    pub(crate) fn hear_by(&mut self, cipher: &impl Cipher, bytes: &[u8], own: Sum) -> Heard {
        match frame::read(bytes) {
            Some((read, proof)) if read.kind == Kind::Offer => {
                let offer = Offer::read(&read.content);
                if offer.version != frame::VERSION {
                    return Heard::Version(offer.version);
                }
                if !is_same(&cut(cipher.hmac(&self.key, &[&bytes[..bytes.len() - frame::PROOF]])), &proof) {
                    return Heard::Stranger;
                }
                self.answer_offer(cipher, read.session, offer, own)
            }
            Some((read, _)) if read.kind == Kind::Tick => {
                let Some(frame) = frame::read_proved(cipher, &self.link_key, self.state.session, bytes) else {
                    return Heard::Nothing;
                };
                let Some(told) = Told::read(&frame.content) else { return Heard::Nothing };
                if frame.answers <= self.state.seen {
                    return Heard::Nothing;
                }
                let event = Event::Heard { session: frame.session, tick: frame.answers, told };
                Heard::Taken(self.go(cipher, event, &[]))
            }
            _ => Heard::Nothing,
        }
    }

    /// The same offer gets the same answer, since the board may have taken the first one. An older offer gets none.
    fn answer_offer(&mut self, cipher: &impl Cipher, session: u32, offer: Offer, own: Sum) -> Heard {
        let own = match &self.offer {
            Some((before, own)) if *before == offer && session == self.state.session => *own,
            _ => {
                let next = step(self.state, Event::Linked(session)).next;
                if session <= self.state.session {
                    return Heard::Nothing;
                }
                self.state = next;
                self.offer = Some((offer, own));
                self.link_key = session_key(cipher, &self.key, session, &own);
                self.sent = Some(0);
                own
            }
        };
        let frame = frame::frame(Kind::Hello, session, 0, 0, &own);
        let proof = hello(cipher, &self.key, session, &offer.challenge, &own);
        Heard::Taken(Some(frame::with_proof(&frame, &proof)))
    }
}
