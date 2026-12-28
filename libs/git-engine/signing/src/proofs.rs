//! Proved with Kani: `cargo kani`. Reading never panics, overflows or reads past the end for every input up to the
//! stated size. When a signature is good is proved in `../rules`.

use crate::packet::{Reader, write_length, write_number};

/// What is written as a length is read as that length, with nothing left over.
#[kani::proof]
#[kani::unwind(8)]
fn lengths_survive() {
    let length: u32 = kani::any();
    let mut out = Vec::new();
    write_length(&mut out, length as usize);
    let mut reader = Reader(&out);
    assert!(reader.length() == Ok(length as usize));
    assert!(reader.is_empty());
}

#[kani::proof]
#[kani::unwind(36)]
fn numbers_survive() {
    let value: [u8; 32] = kani::any();
    let mut out = Vec::new();
    write_number(&mut out, &value);
    let mut reader = Reader(&out);
    assert!(reader.number() == Ok(value));
    assert!(reader.is_empty());
}

/// Two texts of a number never mean the same: whatever is accepted is what would have been written.
#[kani::proof]
#[kani::unwind(36)]
fn a_number_has_one_form() {
    let bytes: [u8; 34] = kani::any();
    let mut reader = Reader(&bytes);
    if let Ok(value) = reader.number() {
        let used = bytes.len() - reader.0.len();
        let mut out = Vec::new();
        write_number(&mut out, &value);
        assert!(out == bytes[..used]);
    }
}

/// Any bytes at all: a packet, or a problem, and never more than was there.
#[kani::proof]
#[kani::unwind(12)]
fn packets_stay_inside() {
    let bytes: [u8; 10] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= bytes.len());
    let mut reader = Reader(&bytes[..length]);
    if let Ok((_, body)) = reader.packet() {
        assert!(body.len() + reader.0.len() < length);
    }
}
