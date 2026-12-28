//! Kani proofs. Each holds for every input of the stated size, not for examples.
//!
//! `cargo kani` in `libs/git-engine/core`. The crate forbids unsafe code, so what is left to prove is that nothing
//! panics or overflows on a stranger's bytes, and that what is written reads back as the same.

use crate::delta::{self, Step, split_size, split_step, write_copy};
use crate::object::{is_unsafe_name, order, split_name};
use crate::pack::{Base, LONGEST, split_entry, write_entry};
use crate::{Kind, ObjectId, bytes, id};
use std::cmp::Ordering;

fn any_kind() -> Kind {
    match kani::any::<u8>() % 4 {
        0 => Kind::Commit,
        1 => Kind::Tree,
        2 => Kind::Blob,
        _ => Kind::Tag,
    }
}

/// Up to `N` arbitrary bytes.
fn some<const N: usize>(bytes: &[u8; N]) -> &[u8] {
    let length: usize = kani::any();
    kani::assume(length <= N);
    &bytes[..length]
}

/// A pack entry's header: any bytes are read or refused, never past their end.
#[kani::proof]
#[kani::unwind(33)]
fn entry_header_reads_any_bytes() {
    let data: [u8; 32] = kani::any();
    let data = some(&data);
    if let Ok((base, size, length)) = split_entry(data) {
        assert!(length <= data.len() && length <= LONGEST);
        assert!(size < 1 << 60);
        if let Base::Back(distance) = base {
            assert!(distance < 1 << 63);
        }
    }
}

/// What is written for an entry reads back as the same kind, base and size, and uses the bytes it says.
#[kani::proof]
#[kani::unwind(33)]
fn entry_header_round_trip() {
    let base = match kani::any::<u8>() % 3 {
        0 => Base::None(any_kind()),
        1 => {
            let distance: u64 = kani::any();
            kani::assume(distance < 1 << 55);
            Base::Back(distance)
        }
        _ => Base::Named(ObjectId(kani::any())),
    };
    let size: u64 = kani::any();
    kani::assume(size < 1 << 60);
    let mut out = [0; LONGEST];
    let length = write_entry(base, size, &mut out);
    assert!(split_entry(&out[..length]) == Ok((base, size, length)));
}

#[kani::proof]
#[kani::unwind(13)]
fn delta_size_reads_any_bytes() {
    let data: [u8; 12] = kani::any();
    let data = some(&data);
    if let Ok((value, rest)) = split_size(data) {
        assert!(value < 1 << 63 && rest.len() < data.len());
    }
}

#[kani::proof]
#[kani::unwind(12)]
fn delta_size_round_trip() {
    let value: u64 = kani::any();
    kani::assume(value < 1 << 63);
    let mut out = Vec::with_capacity(10);
    delta::push_size(value, &mut out);
    assert!(split_size(&out) == Ok((value, &[][..])));
}

/// Every instruction is read or refused, and reading one always gets further: a delta cannot loop.
#[kani::proof]
#[kani::unwind(9)]
fn delta_step_reads_any_bytes() {
    let data: [u8; 8] = kani::any();
    let data = some(&data);
    if let Ok((step, rest)) = split_step(data) {
        assert!(rest.len() < data.len());
        match step {
            Step::Copy { length, .. } => assert!(length >= 1 && length < 1 << 24),
            Step::Insert(new) => assert!(new.len() + rest.len() + 1 == data.len() && !new.is_empty()),
        }
    }
}

/// Every copy this crate writes reads back as the same copy.
#[kani::proof]
#[kani::unwind(9)]
fn delta_copy_round_trip() {
    let from: u32 = kani::any();
    let length: usize = kani::any();
    kani::assume(length >= 1 && length <= 0x1_0000);
    let mut out = [0; 7];
    let end = write_copy(from, length, &mut out);
    let (step, rest) = split_step(&out[..end]).unwrap();
    assert!(step == Step::Copy { from: from as usize, length } && rest.is_empty());
}

/// Going through any delta over any base never fails badly. What comes out has the size the delta claims, and never
/// more than the limit, also when it is refused half way.
#[kani::proof]
#[kani::unwind(8)]
fn delta_pieces_add_up() {
    let base: [u8; 2] = kani::any();
    let delta: [u8; 5] = kani::any();
    let delta = some(&delta);
    let mut total = 0;
    let result = delta::pieces(&base, delta, 3, |piece| {
        total += piece.len() as u64;
        Ok(())
    });
    assert!(total <= 3);
    if result.is_ok() {
        assert!(delta::sizes(delta) == Ok((2, total)));
    }
}

/// The check at the end of `encode` is the truth: the pieces of a delta it lets through are the target.
#[kani::proof]
#[kani::unwind(6)]
fn delta_check_is_sound() {
    let base: [u8; 2] = kani::any();
    let steps: [u8; 3] = kani::any();
    let target: [u8; 2] = kani::any();
    // The sizes have proofs of their own.
    let delta = [2, 2, steps[0], steps[1], steps[2]];
    kani::assume(delta::rebuilds(&base, &delta, &target));
    let mut at = 0;
    let result = delta::pieces(&base, &delta, 2, |piece| {
        for &byte in piece {
            assert!(byte == target[at]);
            at += 1;
        }
        Ok(())
    });
    assert!(result.is_ok() && at == 2);
}

/// The head of a tree's entry: any bytes are read or refused, and reading one always gets further.
#[kani::proof]
#[kani::unwind(14)]
fn tree_entry_reads_any_bytes() {
    let data: [u8; 12] = kani::any();
    let data = some(&data);
    if let Ok((mode, name, rest)) = split_name(data) {
        assert!(!name.is_empty());
        assert!(mode.text().len() + 1 + name.len() + 1 + rest.len() == data.len());
    }
}

/// The order of a tree's entries is a strict order that tells every two entries apart, as a merge over two trees needs.
#[kani::proof]
#[kani::unwind(5)]
fn tree_order_is_total() {
    let names: [[u8; 3]; 3] = kani::any();
    let folder: [bool; 3] = kani::any();
    // Names hold no zero and no slash.
    kani::assume(names.iter().flatten().all(|&byte| byte != 0 && byte != b'/'));
    let [a, b, c] = [some(&names[0]), some(&names[1]), some(&names[2])];
    let [a, b, c] = [(a, folder[0]), (b, folder[1]), (c, folder[2])];
    assert!(order(a, b) == order(b, a).reverse());
    if order(a, b) == Ordering::Equal {
        assert!(a == b);
    }
    if order(a, b) == Ordering::Less && order(b, c) == Ordering::Less {
        assert!(order(a, c) == Ordering::Less);
    }
}

/// `.git` is refused in every mix of upper and lower case.
#[kani::proof]
#[kani::unwind(8)]
#[kani::solver(kissat)]
fn unsafe_names_in_any_case() {
    let mut name = *b".git";
    for at in 1..4 {
        if kani::any() {
            name[at] = name[at].to_ascii_uppercase();
        }
    }
    assert!(is_unsafe_name(&name));
}

/// `.git` with one more byte is refused exactly when some system drops that byte or ends the name there.
#[kani::proof]
#[kani::unwind(8)]
fn unsafe_names_with_an_end() {
    let after: u8 = kani::any();
    let ends = matches!(after, b' ' | b'.' | b':' | b'\\' | b'/');
    assert!(is_unsafe_name(&[b'.', b'g', b'i', b't', after]) == ends);
}

/// The text Git hashes before an object's content is right, for every kind and every size below 65,536.
#[kani::proof]
#[kani::unwind(8)]
fn object_header_is_exact() {
    let kind = any_kind();
    let size: u16 = kani::any();
    let mut buffer = [0; 32];
    let head = id::header(kind, usize::from(size), &mut buffer);
    let name = kind.name().as_bytes();
    assert!(&head[..name.len()] == name && head[name.len()] == b' ' && head[head.len() - 1] == 0);
    assert!(bytes::decimal(&head[name.len() + 1..head.len() - 1]) == Some(u64::from(size)));
}

/// A number in text: any bytes are read or refused, without overflow.
#[kani::proof]
#[kani::unwind(22)]
fn decimal_reads_any_bytes() {
    let data: [u8; 20] = kani::any();
    let _ = bytes::decimal(some(&data));
}

/// Only lower-case hex of exactly the right length is a name, so a name has one spelling.
#[kani::proof]
#[kani::unwind(6)]
fn hex_has_one_spelling() {
    let text: [u8; 4] = kani::any();
    if let Some([a, b]) = id::unhex::<2>(&text) {
        let digit = |value: u8| if value < 10 { b'0' + value } else { b'a' + value - 10 };
        assert!(text == [digit(a >> 4), digit(a & 15), digit(b >> 4), digit(b & 15)]);
    }
}
