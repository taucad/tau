//! A frame between the app and a board: its kind, its session, its counter, the tick that it answers, its content and its
//! proof, at most 53 bytes in all. Numbers have their low byte first.
//!
//! ```text
//! kind 1   session 4   counter 4   answers 4   content 0 to 24   proof 16
//!
//! from the board   1 offer   the link's version 1, the board's kind 2, its firmware's version 2, the challenge 16
//!                  2 tick    its mode 1 (0 idle, 1 armed, 2 stopped by itself), its kind 2, why it refused a program 1, the sum of
//!                            the program that it holds 16, or noughts. `answers` is the tick's own number, and `counter` too
//! from the app     3 hello   16 bytes of its own
//!                  4 arm     the sum of the program whose checks the app holds 16
//!                  5 beat    nothing
//!                  6 stop    nothing
//!                  7 set     a value's place 1, the number asked of it 8
//!                  8 piece   1 to 24 bytes of a program. `answers` is the place of the first. A piece at nought begins anew
//!                  9 last    the program's sum 16. `answers` is its length
//! ```
//!
//! An offer is proved with the board's key, and so is a hello, over more than its own bytes (`board.rs`). Everything else is
//! proved with the key of the session. An offer's first two fields stay where they are in every version, so that an older side
//! can say which of the two is older.

use super::hmac::{Cipher, Key, Sum, cut, is_same};

/// The version of all that is here. Unequal: the app says which side is older and offers the install.
pub const VERSION: u8 = 1;
pub const HEAD: usize = 13;
pub const CONTENT: usize = 24;
pub const PROOF: usize = 16;
pub const LONGEST: usize = HEAD + CONTENT + PROOF;
/// Both sides refuse a link whose packets carry fewer bytes. What a packet carries is the size that was agreed (ATT MTU) less 3.
pub const LEAST_PACKET: usize = 64;

/// Whether a link is wide enough to speak over. `carries`: how many bytes one write or one notification takes.
pub fn is_wide_enough(carries: usize) -> bool {
    carries >= LEAST_PACKET
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[repr(u8)]
pub enum Kind {
    Offer = 1,
    Tick,
    Hello,
    Arm,
    Beat,
    Stop,
    Set,
    Piece,
    Last,
}

impl Kind {
    fn read(byte: u8) -> Option<Kind> {
        Some(match byte {
            1 => Kind::Offer,
            2 => Kind::Tick,
            3 => Kind::Hello,
            4 => Kind::Arm,
            5 => Kind::Beat,
            6 => Kind::Stop,
            7 => Kind::Set,
            8 => Kind::Piece,
            9 => Kind::Last,
            _ => return None,
        })
    }

    /// Whether a frame of this kind can have so much content.
    pub(crate) fn has(self, length: usize) -> bool {
        match self {
            Kind::Offer => length == 21,
            Kind::Tick => length == 20,
            Kind::Hello | Kind::Arm | Kind::Last => length == 16,
            Kind::Beat | Kind::Stop => length == 0,
            Kind::Set => length == 9,
            Kind::Piece => (1..=CONTENT).contains(&length),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Frame {
    pub kind: Kind,
    pub session: u32,
    pub counter: u32,
    pub answers: u32,
    pub length: usize,
    /// Noughts from `length` on.
    pub content: [u8; CONTENT],
}

/// The bytes of one frame, for one write or one notification.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Packet {
    pub(crate) bytes: [u8; LONGEST],
    pub(crate) length: usize,
}

impl Packet {
    pub fn bytes(&self) -> &[u8] {
        &self.bytes[..if self.length < LONGEST { self.length } else { LONGEST }]
    }
}

/// `N` bytes from a place, or noughts where there are none.
pub(crate) fn part<const N: usize>(bytes: &[u8], from: usize) -> [u8; N] {
    let mut out = [0; N];
    let mut at = 0;
    while at < N {
        if from + at < bytes.len() {
            out[at] = bytes[from + at];
        }
        at += 1;
    }
    out
}

pub(crate) fn frame(kind: Kind, session: u32, counter: u32, answers: u32, content: &[u8]) -> Frame {
    let length = if content.len() < CONTENT { content.len() } else { CONTENT };
    Frame { kind, session, counter, answers, length, content: part(content, 0) }
}

/// A frame without its proof, and how long that is.
fn unproved(frame: &Frame) -> Packet {
    let mut bytes = [0; LONGEST];
    let (session, counter, answers) = (frame.session.to_le_bytes(), frame.counter.to_le_bytes(), frame.answers.to_le_bytes());
    bytes[0] = frame.kind as u8;
    let mut at = 0;
    while at < 4 {
        bytes[1 + at] = session[at];
        bytes[5 + at] = counter[at];
        bytes[9 + at] = answers[at];
        at += 1;
    }
    at = 0;
    while at < CONTENT {
        if at < frame.length {
            bytes[HEAD + at] = frame.content[at];
        }
        at += 1;
    }
    Packet { bytes, length: HEAD + if frame.length < CONTENT { frame.length } else { CONTENT } }
}

pub(crate) fn with_proof(frame: &Frame, proof: &Sum) -> Packet {
    let mut packet = unproved(frame);
    let mut at = 0;
    while at < PROOF {
        packet.bytes[packet.length + at] = proof[at];
        at += 1;
    }
    packet.length += PROOF;
    packet
}

pub(crate) fn write(cipher: &impl Cipher, key: &Key, frame: &Frame) -> Packet {
    with_proof(frame, &cut(cipher.hmac(key, &[unproved(frame).bytes()])))
}

/// A frame and what it gives as its proof. `None` when the bytes have not the form of any frame.
pub(crate) fn read(bytes: &[u8]) -> Option<(Frame, Sum)> {
    if bytes.len() < HEAD + PROOF || bytes.len() > LONGEST {
        return None;
    }
    let length = bytes.len() - HEAD - PROOF;
    let kind = Kind::read(bytes[0])?;
    if !kind.has(length) {
        return None;
    }
    let mut content = part::<CONTENT>(bytes, HEAD);
    let mut at = 0;
    while at < CONTENT {
        if at >= length {
            content[at] = 0;
        }
        at += 1;
    }
    let number = |from| u32::from_le_bytes(part(bytes, from));
    let frame = Frame { kind, session: number(1), counter: number(5), answers: number(9), length, content };
    Some((frame, part(bytes, HEAD + length)))
}

/// A frame of this session, only when its proof is right (ELC-I12).
pub(crate) fn read_proved(cipher: &impl Cipher, key: &Key, session: u32, bytes: &[u8]) -> Option<Frame> {
    let (frame, proof) = read(bytes)?;
    if frame.session != session {
        return None;
    }
    let right = cut(cipher.hmac(key, &[&bytes[..bytes.len() - PROOF]]));
    if is_same(&right, &proof) { Some(frame) } else { None }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Mode {
    /// Nothing moves, and an "arm" may be taken.
    Idle,
    /// The channels give what the program says.
    Armed,
    /// It heard nothing for too long and stopped by itself. It needs a "stop" before it can be armed.
    Safe,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Offer {
    pub version: u8,
    pub kind: u16,
    pub firmware: u16,
    pub challenge: Sum,
}

impl Offer {
    pub(crate) fn write(&self) -> [u8; 21] {
        let mut out = [0; 21];
        let ([k0, k1], [f0, f1]) = (self.kind.to_le_bytes(), self.firmware.to_le_bytes());
        [out[0], out[1], out[2], out[3], out[4]] = [self.version, k0, k1, f0, f1];
        out[5..].copy_from_slice(&self.challenge);
        out
    }

    pub(crate) fn read(content: &[u8; CONTENT]) -> Offer {
        Offer {
            version: content[0],
            kind: u16::from_le_bytes(part(content, 1)),
            firmware: u16::from_le_bytes(part(content, 3)),
            challenge: part(content, 5),
        }
    }
}

/// What a board says of itself ten times a second.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Told {
    pub mode: Mode,
    /// What kind of board it is (`board::PICO_W`).
    pub kind: u16,
    /// Why it did not take the last program that was sent, as `take::Refused` numbers it. Nought: it did, or none was sent.
    pub refused: u8,
    /// The sum of the program that it holds.
    pub holds: Option<Sum>,
}

const NOUGHTS: Sum = [0; 16];

impl Told {
    pub(crate) fn write(&self) -> [u8; 20] {
        let mut out = [0; 20];
        let [k0, k1] = self.kind.to_le_bytes();
        [out[0], out[1], out[2], out[3]] = [self.mode as u8, k0, k1, self.refused];
        if let Some(sum) = &self.holds {
            out[4..].copy_from_slice(sum);
        }
        out
    }

    pub(crate) fn read(content: &[u8; CONTENT]) -> Option<Told> {
        let mode = match content[0] {
            0 => Mode::Idle,
            1 => Mode::Armed,
            2 => Mode::Safe,
            _ => return None,
        };
        let sum = part(content, 4);
        let holds = if is_same(&sum, &NOUGHTS) { None } else { Some(sum) };
        Some(Told { mode, kind: u16::from_le_bytes(part(content, 1)), refused: content[3], holds })
    }
}

/// The place of a live value and the number that is asked of it.
pub(crate) fn write_set(value: u8, number: i64) -> [u8; 9] {
    let mut out = [value; 9];
    out[1..].copy_from_slice(&number.to_le_bytes());
    out
}

pub(crate) fn read_set(content: &[u8; CONTENT]) -> (u8, i64) {
    (content[0], i64::from_le_bytes(part(content, 1)))
}
