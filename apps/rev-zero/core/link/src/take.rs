//! Takes a program that comes in pieces: only when each had a valid proof and its counter in order, and the sum is that of
//! the bytes.
//!
//! `board.rs` hands on only pieces that had both. A piece says where it goes, and the one at nought begins anew, so a piece that
//! was lost is noticed at the next. Nothing is held before the last frame has come.

use super::hmac::{Cipher, Sum, is_same};
use super::table::{self, BYTES, Fault, Table, Unread};

/// Why a program was not taken, as a tick tells it. The app says it in words.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[repr(u8)]
pub enum Refused {
    /// A piece is missing. The app sends it again.
    Piece = 1,
    /// The sum in the last frame is not that of the bytes. The app sends it again.
    Sum,
    /// A schema that the board's firmware does not know.
    Schema,
    /// The bytes are no table.
    Form,
    Count,
    Range,
    Speed,
    Formula,
    Follows,
    Period,
    Pin,
    /// This kind of board cannot give a channel what it asks for (`board::fits`).
    Board,
}

impl Refused {
    /// From the number in a tick (`frame::Told::refused`).
    pub fn read(number: u8) -> Option<Refused> {
        use Refused::*;
        let all = [Piece, Sum, Schema, Form, Count, Range, Speed, Formula, Follows, Period, Pin, Board];
        all.get((number as usize).wrapping_sub(1)).copied()
    }

    /// Whether the same program may be taken when it is sent once more.
    pub fn is_of_the_way(self) -> bool {
        matches!(self, Refused::Piece | Refused::Sum)
    }
}

pub(crate) fn of_fault(fault: Fault) -> Refused {
    match fault {
        Fault::Count => Refused::Count,
        Fault::Range => Refused::Range,
        Fault::Speed => Refused::Speed,
        Fault::Formula => Refused::Formula,
        Fault::Follows => Refused::Follows,
        Fault::Period => Refused::Period,
        Fault::Pin => Refused::Pin,
    }
}

/// The bytes that have come so far. `N` is [`BYTES`], and less in a proof.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Taker<const N: usize = BYTES> {
    pub bytes: [u8; N],
    pub taken: usize,
}

impl<const N: usize> Taker<N> {
    pub const EMPTY: Taker<N> = Taker { bytes: [0; N], taken: 0 };

    /// Puts a piece in its place. After a gap all is thrown away.
    pub fn piece(&mut self, at: u32, piece: &[u8]) -> Result<(), Refused> {
        if at == 0 {
            self.taken = 0;
        }
        if at as usize != self.taken || self.taken > N || piece.len() > N - self.taken {
            self.taken = 0;
            return Err(Refused::Piece);
        }
        let mut one = 0;
        while one < piece.len() {
            self.bytes[self.taken + one] = piece[one];
            one += 1;
        }
        self.taken += piece.len();
        Ok(())
    }

    /// The program, when all of it has come and its sum is that of the last frame. Either way the next begins anew.
    pub fn last(&mut self, cipher: &impl Cipher, length: u32, sum: &Sum) -> Result<Table, Refused> {
        let taken = self.taken;
        self.taken = 0;
        if taken == 0 || taken > N || taken != length as usize {
            return Err(Refused::Piece);
        }
        let bytes = &self.bytes[..taken];
        if !is_same(&cipher.sum(bytes), sum) {
            return Err(Refused::Sum);
        }
        let table = match table::read(bytes) {
            Ok(table) => table,
            Err(Unread::Schema) => return Err(Refused::Schema),
            Err(Unread::Form) => return Err(Refused::Form),
        };
        match table::look_at(&table) {
            Ok(()) => Ok(table),
            Err(fault) => Err(of_fault(fault)),
        }
    }
}
